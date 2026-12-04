import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { JsonRpcProvider } from 'ethers';
import { MetaEarthSDK } from 'meta-earth-js-sdk';
import { compileFairDropRegistry } from '../contracts/compile.js';

dotenv.config();

async function main(): Promise<void> {
  const startedAtUtc = new Date().toISOString();
  const evmRpcUrl = process.env.ME_EVM_RPC_URL || 'http://118.175.0.249:8545';
  const evmChainId = Number(process.env.ME_EVM_CHAIN_ID || '400');

  console.log('=== Stage 4: FairDropProofRegistry EVM Testnet Deployment Script ===');
  console.log('UTC Timestamp:', startedAtUtc);

  // 1. Compile Solidity contract
  const compiled = compileFairDropRegistry();
  console.log(
    `[COMPILED] ${compiled.contractName} (ABI items: ${compiled.abi.length}, Bytecode bytes: ${
      (compiled.bytecode.length - 2) / 2
    })`
  );

  // 2. Initialize SDK & load or create test-only ETH-derived deployer wallet
  const sdk = new MetaEarthSDK({
    config: {
      network: 'testnet',
      evmRpcUrl,
      evmChainId,
      timeout: 30_000,
    },
  });
  await sdk.initialize();

  let deployerMeAddress: string;
  let walletSource: 'ENV_PRIVATE_KEY' | 'ENV_MNEMONIC' | 'EPHEMERAL_UNFUNDED';

  if (process.env.ME_TEST_DEPLOYER_PRIVATE_KEY?.trim()) {
    const w = await sdk.wallet.createPrivateKeyWallet(
      process.env.ME_TEST_DEPLOYER_PRIVATE_KEY.trim(),
      'eth'
    );
    deployerMeAddress = w.address;
    walletSource = 'ENV_PRIVATE_KEY';
  } else if (process.env.ME_TEST_DEPLOYER_MNEMONIC?.trim()) {
    const w = await sdk.wallet.createMnemonicWallet(
      process.env.ME_TEST_DEPLOYER_MNEMONIC.trim(),
      0,
      'eth'
    );
    deployerMeAddress = w.address;
    walletSource = 'ENV_MNEMONIC';
  } else {
    const w = await sdk.wallet.createMnemonicWallet(undefined, 0, 'eth');
    deployerMeAddress = w.address;
    walletSource = 'EPHEMERAL_UNFUNDED';
  }

  const deployer0xAddress = sdk.wallet.convertMeTo0xAddress(deployerMeAddress);
  console.log('[Deployer]', { walletSource, deployerMeAddress, deployer0xAddress });

  // 3. Check EVM RPC Chain ID, gas price, estimateGas for deployment, and deployer balance
  const provider = new JsonRpcProvider(evmRpcUrl);
  const network = await provider.getNetwork();
  const blockNumber = await provider.getBlockNumber();
  const balanceWei = await provider.getBalance(deployer0xAddress);
  const feeData = await provider.getFeeData();

  let estimatedDeployGas: string | null = null;
  let estimateError: string | null = null;
  try {
    const est = await provider.estimateGas({
      from: deployer0xAddress,
      data: compiled.bytecode,
    });
    estimatedDeployGas = est.toString();
  } catch (err) {
    estimateError = err instanceof Error ? err.message : String(err);
  }
  provider.destroy();

  console.log('[Pre-flight Check]', {
    chainId: network.chainId.toString(),
    blockNumber,
    balanceWei: balanceWei.toString(),
    gasPriceWei: feeData.gasPrice?.toString() ?? null,
    estimatedDeployGas,
    estimateError,
  });

  const report: Record<string, unknown> = {
    timestampUtc: startedAtUtc,
    evmRpcUrl,
    chainId: network.chainId.toString(),
    blockNumber,
    walletSource,
    deployerMeAddress,
    deployer0xAddress,
    balanceWei: balanceWei.toString(),
    gasPriceWei: feeData.gasPrice?.toString() ?? null,
    estimatedDeployGas,
    estimateError,
  };

  if (balanceWei === 0n) {
    // Also verify sdk.contract.getEvmContractInfo on live EVM Testnet
    const accountInfo = await sdk.contract.getEvmContractInfo(deployer0xAddress);
    report.sdkGetEvmContractInfoCheck = {
      address: accountInfo.address,
      chainId: accountInfo.chainId.toString(),
      isContract: accountInfo.isContract,
      balance: accountInfo.balance.toString(),
      transactionCount: accountInfo.transactionCount,
    };

    // Still test SDK's deployEvmContract error handling on 0-balance wallet to verify it fails cleanly!
    let sdkDeployZeroBalanceError: string | null = null;
    try {
      await sdk.contract.deployEvmContract({
        sender: deployerMeAddress,
        abi: compiled.abi as any,
        bytecode: compiled.bytecode,
        constructorArgs: [],
      });
    } catch (err) {
      sdkDeployZeroBalanceError = err instanceof Error ? err.message : String(err);
    }

    report.status = 'BLOCKED_NO_TESTNET_GAS';
    report.sdkDeployZeroBalanceRejected = sdkDeployZeroBalanceError !== null;
    report.sdkDeployZeroBalanceError = sdkDeployZeroBalanceError;

    const outPath = path.resolve(process.cwd(), 'poc/evm-deploy-evidence.json');
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
    console.warn(
      `[BLOCKED] Deployer balance is 0 wei. SDK properly rejected unfunded deployment: ${sdkDeployZeroBalanceError}`
    );
    console.log(`[SAVED] Deployment preflight evidence saved to ${outPath}`);
    sdk.destroy();
    return;
  }

  // 4. Deploy via official SDK
  console.log('[DEPLOYING] Broadcasting FairDropProofRegistry via sdk.contract.deployEvmContract...');
  const deployment = await sdk.contract.deployEvmContract({
    sender: deployerMeAddress,
    abi: compiled.abi as any,
    bytecode: compiled.bytecode,
    constructorArgs: [],
  });

  console.log('[DEPLOYED]', {
    contractAddress: deployment.contractAddress,
    transactionHash: deployment.transactionHash,
  });

  const info = await sdk.contract.getEvmContractInfo(deployment.contractAddress);

  // 5. Execute registerEvent + read back via queryEvmContract
  const eventIdHex =
    '0x' + crypto.createHash('sha256').update(`fairdrop_poc_${startedAtUtc}`).digest('hex');
  const configHashHex =
    '0x' + crypto.createHash('sha256').update('{"mode":"HYBRID","quota":100}').digest('hex');

  const writeRes = await sdk.contract.executeEvmContract({
    sender: deployerMeAddress,
    contractAddress: deployment.contractAddress,
    abi: compiled.abi as any,
    method: 'registerEvent',
    args: [eventIdHex, configHashHex],
    value: '0',
  });

  const readRes = await sdk.contract.queryEvmContract({
    contractAddress: deployment.contractAddress,
    abi: compiled.abi as any,
    method: 'getEventProofData',
    args: [eventIdHex],
  });

  report.status = 'PASS';
  report.deployment = {
    contractAddress: deployment.contractAddress,
    transactionHash: deployment.transactionHash,
  };
  report.contractInfo = {
    address: info.address,
    chainId: info.chainId.toString(),
    isContract: info.isContract,
    transactionCount: info.transactionCount,
  };
  report.registerEventTxHash = writeRes.transactionHash;
  report.queriedProofData = Array.isArray(readRes)
    ? readRes.map((v) => (typeof v === 'bigint' ? v.toString() : v))
    : readRes;

  const outPath = path.resolve(process.cwd(), 'poc/evm-deploy-evidence.json');
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  console.log(`[PASS] Full deployment & write/read evidence saved to ${outPath}`);
  sdk.destroy();
}

main().catch((err) => {
  console.error('[FATAL]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
