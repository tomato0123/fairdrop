import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { JsonRpcProvider } from 'ethers';
import { MetaEarthSDK } from 'meta-earth-js-sdk';
import {
  compileFairDropRegistry,
  compileFairDropTicket721,
} from '../contracts/compile.js';

dotenv.config();

async function main(): Promise<void> {
  const startedAtUtc = new Date().toISOString();
  const stamp = startedAtUtc.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const evmRpcUrl = process.env.ME_EVM_RPC_URL || 'http://118.175.0.249:8545';
  const evmChainId = Number(process.env.ME_EVM_CHAIN_ID || '400');

  if (
    !process.env.ME_TEST_DEPLOYER_PRIVATE_KEY?.trim() &&
    !process.env.ME_TEST_DEPLOYER_MNEMONIC?.trim()
  ) {
    console.error(
      '[ERROR] ME_TEST_DEPLOYER_PRIVATE_KEY or ME_TEST_DEPLOYER_MNEMONIC must be set in .env for v1 Testnet deployment.'
    );
    process.exit(1);
  }

  const registry = compileFairDropRegistry();
  const ticket721 = compileFairDropTicket721();

  const sdk = new MetaEarthSDK({
    config: { network: 'testnet', evmRpcUrl, evmChainId, timeout: 30_000 },
  });
  await sdk.initialize();

  const wallet = process.env.ME_TEST_DEPLOYER_PRIVATE_KEY?.trim()
    ? await sdk.wallet.createPrivateKeyWallet(
        process.env.ME_TEST_DEPLOYER_PRIVATE_KEY.trim(),
        'eth'
      )
    : await sdk.wallet.createMnemonicWallet(
        process.env.ME_TEST_DEPLOYER_MNEMONIC!.trim(),
        0,
        'eth'
      );

  const deployer0x = sdk.wallet.convertMeTo0xAddress(wallet.address);
  const provider = new JsonRpcProvider(evmRpcUrl);
  const balanceWei = await provider.getBalance(deployer0x);
  const blockNumber = await provider.getBlockNumber();
  provider.destroy();

  const outFile = path.resolve(process.cwd(), `evidence/deploy/${stamp}.json`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });

  if (balanceWei === 0n) {
    const blocked = {
      timestampUtc: startedAtUtc,
      status: 'BLOCKED_NO_TESTNET_GAS',
      evmRpcUrl,
      evmChainId,
      blockNumber,
      deployerMeAddress: wallet.address,
      deployer0xAddress: deployer0x,
      balanceWei: '0',
    };
    fs.writeFileSync(outFile, JSON.stringify(blocked, null, 2), 'utf8');
    console.warn(`[BLOCKED] Balance is 0 wei. Evidence written to ${outFile}`);
    sdk.destroy();
    return;
  }

  const regDeploy = await sdk.contract.deployEvmContract({
    sender: wallet.address,
    abi: registry.abi as any,
    bytecode: registry.bytecode,
    constructorArgs: [],
  });

  const tktDeploy = await sdk.contract.deployEvmContract({
    sender: wallet.address,
    abi: ticket721.abi as any,
    bytecode: ticket721.bytecode,
    constructorArgs: [],
  });

  const eventId = '0x' + crypto.createHash('sha256').update(`fairdrop_v1_${stamp}`).digest('hex');
  const configHash = '0x' + crypto.createHash('sha256').update('FAIRDROP_V1_TEST').digest('hex');
  const nowSec = Math.floor(Date.now() / 1000);

  const regTx = await sdk.contract.executeEvmContract({
    sender: wallet.address,
    contractAddress: regDeploy.contractAddress,
    abi: registry.abi as any,
    method: 'registerEvent',
    args: [eventId, configHash, nowSec - 60, nowSec + 86400],
    value: '0',
  });

  const readBack = await sdk.contract.queryEvmContract({
    contractAddress: regDeploy.contractAddress,
    abi: registry.abi as any,
    method: 'getEventProofData',
    args: [eventId],
  });

  const evidence = {
    timestampUtc: startedAtUtc,
    status: 'PASS',
    evmRpcUrl,
    evmChainId,
    registryContractAddress: regDeploy.contractAddress,
    registryDeployTxHash: regDeploy.transactionHash,
    ticket721ContractAddress: tktDeploy.contractAddress,
    ticket721DeployTxHash: tktDeploy.transactionHash,
    registerEventTxHash: regTx.transactionHash,
    readBack: Array.isArray(readBack)
      ? readBack.map((v) => (typeof v === 'bigint' ? v.toString() : v))
      : readBack,
  };
  fs.writeFileSync(outFile, JSON.stringify(evidence, null, 2), 'utf8');
  console.log(`[PASS] Deployment evidence saved to ${outFile}`);
  sdk.destroy();
}

main().catch((err) => {
  console.error('[FATAL]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
