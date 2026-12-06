/**
 * Deploy FairDropEscrow to the ME EVM testnet, run one smoke createEvent, read it back,
 * and write evidence to evidence/deploy/escrow-<timestamp>.json.
 *
 * Env:
 *   ME_EVM_RPC_URL                 (required) ME EVM JSON-RPC endpoint
 *   ME_EVM_CHAIN_ID                (required) e.g. 400
 *   ME_TEST_DEPLOYER_PRIVATE_KEY   (required) funded test-only key; never printed or written
 *   ATTESTER_PRIVATE_KEY           (optional) its address gets ATTESTER_ROLE; key never printed
 *   ESCROW_SMOKE_DEPOSIT_WEI       (optional) smoke event deposit, default 1e12 wei
 *   ESCROW_SMOKE_BOND_WEI          (optional) smoke event bond (msg.value), default 1e12 wei
 *
 * Evidence contains only values taken from mined receipts and on-chain reads.
 *
 * ME testnet quirks: eth_estimateGas may return only intrinsic gas, so every transaction
 * uses an explicit gasLimit; receipt gasUsed values may look unusual and are recorded as-is.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import {
  Contract,
  ContractFactory,
  JsonRpcProvider,
  Wallet,
  keccak256,
  toUtf8Bytes,
  type TransactionReceipt,
} from 'ethers';
import { compileFairDropEscrow } from '../contracts/compile.js';

dotenv.config();

const DEPLOY_GAS_LIMIT = 3_000_000n;
const CALL_GAS_LIMIT = 500_000n;

function fail(message: string): never {
  console.error(`[ERROR] ${message}`);
  process.exit(1);
}

function normalizeKey(raw: string): string {
  const k = raw.trim();
  return k.startsWith('0x') ? k : `0x${k}`;
}

function requireSuccess(label: string, receipt: TransactionReceipt | null): TransactionReceipt {
  if (!receipt) throw new Error(`${label}: no receipt returned`);
  if (receipt.status !== 1) throw new Error(`${label}: transaction reverted (tx ${receipt.hash})`);
  return receipt;
}

function receiptSummary(r: TransactionReceipt) {
  return {
    txHash: r.hash,
    blockNumber: r.blockNumber,
    gasUsed: r.gasUsed.toString(),
    status: r.status,
  };
}

async function main(): Promise<void> {
  const rpcUrl = process.env.ME_EVM_RPC_URL?.trim();
  const chainIdRaw = process.env.ME_EVM_CHAIN_ID?.trim();
  const deployerKey = process.env.ME_TEST_DEPLOYER_PRIVATE_KEY?.trim();
  if (!deployerKey) {
    fail(
      'ME_TEST_DEPLOYER_PRIVATE_KEY is not set in .env. Fund a test-only key on the ME EVM testnet, ' +
        'put it in .env, and re-run `npm run deploy:escrow`. Nothing was deployed and no evidence was written.'
    );
  }
  if (!rpcUrl) fail('ME_EVM_RPC_URL is not set in .env.');
  if (!chainIdRaw || !Number.isInteger(Number(chainIdRaw))) fail('ME_EVM_CHAIN_ID is not set to an integer in .env.');
  const expectedChainId = BigInt(chainIdRaw);

  const startedAtUtc = new Date().toISOString();
  const stamp = startedAtUtc.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

  const compiled = compileFairDropEscrow();
  console.log(
    `[COMPILED] ${compiled.contractName} (evmVersion paris, ${(compiled.bytecode.length - 2) / 2} bytes init code)`
  );

  const provider = new JsonRpcProvider(rpcUrl, Number(expectedChainId), { staticNetwork: true });
  const network = await provider.getNetwork();
  const rpcChainId = BigInt(await provider.send('eth_chainId', []));
  if (rpcChainId !== expectedChainId) {
    fail(`RPC chainId ${rpcChainId} does not match ME_EVM_CHAIN_ID ${expectedChainId}.`);
  }

  let deployer: Wallet;
  try {
    deployer = new Wallet(normalizeKey(deployerKey), provider);
  } catch {
    fail('ME_TEST_DEPLOYER_PRIVATE_KEY is not a valid private key.');
  }
  const balanceWei = await provider.getBalance(deployer.address);
  const feeData = await provider.getFeeData();
  const gasPrice = feeData.gasPrice ?? 1_000_000_000n;
  console.log('[Deployer]', {
    address: deployer.address,
    chainId: network.chainId.toString(),
    balanceWei: balanceWei.toString(),
    gasPriceWei: gasPrice.toString(),
  });

  const smokeDeposit = BigInt(process.env.ESCROW_SMOKE_DEPOSIT_WEI?.trim() || '1000000000000');
  const smokeBond = BigInt(process.env.ESCROW_SMOKE_BOND_WEI?.trim() || '1000000000000');
  const worstCaseCost = (DEPLOY_GAS_LIMIT + 2n * CALL_GAS_LIMIT) * gasPrice + smokeBond;
  if (balanceWei < worstCaseCost) {
    fail(
      `Deployer balance ${balanceWei} wei is below the worst-case cost ${worstCaseCost} wei ` +
        '(deploy + role grant + smoke createEvent). Fund the test deployer and re-run. Nothing was deployed.'
    );
  }

  const txOverrides = { gasLimit: CALL_GAS_LIMIT, gasPrice, type: 0 as const };

  // 1. Deploy.
  console.log('[DEPLOYING] FairDropEscrow ...');
  const factory = new ContractFactory(compiled.abi as any, compiled.bytecode, deployer);
  const deployTx = await factory.getDeployTransaction();
  const sentDeploy = await deployer.sendTransaction({
    ...deployTx,
    gasLimit: DEPLOY_GAS_LIMIT,
    gasPrice,
    type: 0,
  });
  const deployReceipt = requireSuccess('deploy', await sentDeploy.wait());
  const escrowAddress = deployReceipt.contractAddress;
  if (!escrowAddress) throw new Error('deploy: receipt has no contractAddress');
  const code = await provider.getCode(escrowAddress);
  if (code === '0x') throw new Error(`deploy: no code at ${escrowAddress}`);
  console.log('[DEPLOYED]', { escrowAddress, txHash: deployReceipt.hash });

  const escrow = new Contract(escrowAddress, compiled.abi as any, deployer);

  // 2. Optional attester role.
  let attesterGrant: Record<string, unknown> | null = null;
  const attesterKey = process.env.ATTESTER_PRIVATE_KEY?.trim();
  if (attesterKey) {
    let attesterAddress: string;
    try {
      attesterAddress = new Wallet(normalizeKey(attesterKey)).address;
    } catch {
      fail('ATTESTER_PRIVATE_KEY is set but is not a valid private key.');
    }
    const role = keccak256(toUtf8Bytes('ATTESTER_ROLE'));
    const tx = await escrow.grantRole(role, attesterAddress, txOverrides);
    const r = requireSuccess('grantRole(ATTESTER_ROLE)', await tx.wait());
    const hasRole: boolean = await escrow.hasRole(role, attesterAddress);
    attesterGrant = { attesterAddress, hasRole, ...receiptSummary(r) };
    console.log('[ATTESTER]', { attesterAddress, hasRole, txHash: r.hash });
  } else {
    console.log('[ATTESTER] ATTESTER_PRIVATE_KEY not set; skipping ATTESTER_ROLE grant.');
  }

  // 3. Smoke createEvent + read back.
  const latest = await provider.getBlock('latest');
  const chainNow = BigInt(latest?.timestamp ?? Math.floor(Date.now() / 1000));
  const revealDeadline = chainNow + 3_600n;
  const eventEnd = chainNow + 7_200n;
  const policy = 1; // TO_ATTENDEES
  const eventId = '0x' + crypto.createHash('sha256').update(`fairdrop_escrow_smoke_${stamp}`).digest('hex');
  const createTx = await escrow.createEvent(eventId, smokeDeposit, revealDeadline, eventEnd, policy, {
    ...txOverrides,
    value: smokeBond,
  });
  const createReceipt = requireSuccess('createEvent', await createTx.wait());
  const createdLog = createReceipt.logs
    .map((l) => {
      try {
        return escrow.interface.parseLog(l);
      } catch {
        return null;
      }
    })
    .find((l) => l?.name === 'EventCreated');

  const ev = await escrow.getFunction('getEventInfo')(eventId);
  const contractBalanceWei = await provider.getBalance(escrowAddress);
  const readBack = {
    organizer: ev.organizer as string,
    revealDeadline: ev.revealDeadline.toString(),
    eventEnd: ev.eventEnd.toString(),
    policy: Number(ev.policy),
    status: Number(ev.status),
    deposit: ev.deposit.toString(),
    bond: ev.bond.toString(),
    registeredCount: Number(ev.registeredCount),
  };
  const readBackMatches =
    readBack.organizer.toLowerCase() === deployer.address.toLowerCase() &&
    readBack.status === 1 &&
    readBack.deposit === smokeDeposit.toString() &&
    readBack.bond === smokeBond.toString() &&
    readBack.revealDeadline === revealDeadline.toString() &&
    readBack.eventEnd === eventEnd.toString() &&
    readBack.policy === policy;
  console.log('[SMOKE]', { eventId, txHash: createReceipt.hash, readBackMatches });

  const evidence = {
    timestampUtc: startedAtUtc,
    status: readBackMatches && createdLog ? 'PASS' : 'READBACK_MISMATCH',
    contract: 'FairDropEscrow',
    compiler: { evmVersion: 'paris', optimizerRuns: 200 },
    evmRpcUrl: rpcUrl,
    chainId: rpcChainId.toString(),
    deployerAddress: deployer.address,
    escrowAddress,
    deploy: receiptSummary(deployReceipt),
    attesterGrant,
    smokeCreateEvent: {
      eventId,
      deposit: smokeDeposit.toString(),
      bond: smokeBond.toString(),
      revealDeadline: revealDeadline.toString(),
      eventEnd: eventEnd.toString(),
      policy: 'TO_ATTENDEES',
      eventCreatedLogFound: Boolean(createdLog),
      ...receiptSummary(createReceipt),
    },
    readBack,
    contractBalanceWei: contractBalanceWei.toString(),
    note: 'All tx hashes, addresses and block numbers are taken from mined receipts; gasUsed is recorded as reported by the ME EVM node.',
  };

  const outFile = path.resolve(process.cwd(), `evidence/deploy/escrow-${stamp}.json`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(evidence, null, 2) + '\n', 'utf8');
  console.log(`[${evidence.status}] Evidence written to ${outFile}`);
  provider.destroy();
  if (evidence.status !== 'PASS') process.exit(1);
}

main().catch((err) => {
  // Error messages from ethers never include the private key; still avoid dumping full objects.
  console.error('[FATAL]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
