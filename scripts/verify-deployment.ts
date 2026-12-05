import dotenv from 'dotenv';
import { MetaEarthSDK } from 'meta-earth-js-sdk';

dotenv.config();

async function main(): Promise<void> {
  const addr = process.argv[2];
  if (!addr) {
    console.error('Usage: npx tsx scripts/verify-deployment.ts <contract-address>');
    process.exit(1);
  }
  const evmRpcUrl = process.env.ME_EVM_RPC_URL || 'http://118.175.0.249:8545';
  const evmChainId = Number(process.env.ME_EVM_CHAIN_ID || '400');

  const sdk = new MetaEarthSDK({
    config: { network: 'testnet', evmRpcUrl, evmChainId, timeout: 15_000 },
  });
  await sdk.initialize();
  const info = await sdk.contract.getEvmContractInfo(addr);
  console.log({
    address: info.address,
    chainId: info.chainId.toString(),
    isContract: info.isContract,
    bytecodeBytes: (info.bytecode.length - 2) / 2,
    balanceWei: info.balance.toString(),
    transactionCount: info.transactionCount,
  });
  sdk.destroy();
}

main().catch((err) => {
  console.error('[FATAL]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
