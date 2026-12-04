import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { MetaEarthSDK } from 'meta-earth-js-sdk';

dotenv.config();

interface EndpointCheckResult {
  name: string;
  url: string;
  ok: boolean;
  status?: number;
  dataSummary?: unknown;
  error?: string;
}

async function fetchWithTimeout(url: string, init?: RequestInit, timeoutMs = 12_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function rpcCall(rpcUrl: string, method: string, params: unknown[] = []): Promise<unknown> {
  const res = await fetchWithTimeout(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }
  const json = (await res.json()) as { result?: unknown; error?: { code: number; message: string } };
  if (json.error) {
    throw new Error(`RPC error ${json.error.code}: ${json.error.message}`);
  }
  return json.result;
}

async function checkHttpJson(name: string, url: string): Promise<EndpointCheckResult> {
  try {
    const res = await fetchWithTimeout(url);
    const text = await res.text();
    let parsed: unknown = text.slice(0, 200);
    try {
      parsed = JSON.parse(text);
    } catch {
      // keep snippet
    }
    return { name, url, ok: res.ok, status: res.status, dataSummary: parsed };
  } catch (err) {
    return {
      name,
      url,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function main(): Promise<void> {
  const startedAtUtc = new Date().toISOString();
  const evmRpcUrl = process.env.ME_EVM_RPC_URL || 'http://118.175.0.249:8545';
  const evmChainIdExpected = Number(process.env.ME_EVM_CHAIN_ID || '400');

  console.log('=== Stage 2: Meta Earth SDK & Network Smoke Test ===');
  console.log('UTC Timestamp:', startedAtUtc);
  console.log('Node Version:', process.version);

  // 1. SDK Initialization
  const sdk = new MetaEarthSDK({
    config: {
      network: 'testnet',
      evmRpcUrl,
      evmChainId: evmChainIdExpected,
      debug: true,
      timeout: 15_000,
    },
  });

  await sdk.initialize();

  const sdkMeta = {
    version: sdk.getVersion(),
    network: sdk.getCurrentNetwork(),
    environment: sdk.getEnvironment(),
    initialized: sdk.isInitialized(),
    config: sdk.getConfig(),
  };
  console.log('[SDK Meta]', sdkMeta);

  // 2. SDK Hub Queries (uses SDK internal TEST_NET_CONFIG: http://118.175.0.249:26657)
  let sdkNodeVersion: unknown = null;
  let sdkNodeVersionError: string | null = null;
  try {
    sdkNodeVersion = await sdk.wallet.getNodeVersion('hub');
    console.log('[SDK getNodeVersion(hub)] OK');
  } catch (err) {
    sdkNodeVersionError = err instanceof Error ? err.message : String(err);
    console.error('[SDK getNodeVersion(hub)] FAIL:', sdkNodeVersionError);
  }

  let sdkNetworkStatus: unknown = null;
  let sdkNetworkStatusError: string | null = null;
  try {
    sdkNetworkStatus = await sdk.wallet.getNetworkStatus('hub');
    console.log('[SDK getNetworkStatus(hub)] OK');
  } catch (err) {
    sdkNetworkStatusError = err instanceof Error ? err.message : String(err);
    console.error('[SDK getNetworkStatus(hub)] FAIL:', sdkNetworkStatusError);
  }

  // 3. Compare me-docs HTTPS Hub endpoints & Explorer vs SDK IP endpoints
  const docsHubRpcCheck = await checkHttpJson(
    'me-docs Hub RPC (/status)',
    'https://beta-hub-26657.explorer-testnet.me/status'
  );
  const docsHubRestCheck = await checkHttpJson(
    'me-docs Hub REST (node_info)',
    'https://beta-hub-1317.explorer-testnet.me/cosmos/base/tendermint/v1beta1/node_info'
  );
  const sdkHubRestCheck = await checkHttpJson(
    'SDK Default Hub REST (node_info)',
    'http://118.175.0.249:1317/cosmos/base/tendermint/v1beta1/node_info'
  );
  const explorerCheck = await checkHttpJson(
    'Testnet Explorer Homepage',
    'https://www.explorer-testnet.me/'
  );

  // 4. EVM Testnet JSON-RPC direct checks
  const evmResults: Record<string, unknown> = {};
  try {
    const chainIdHex = (await rpcCall(evmRpcUrl, 'eth_chainId')) as string;
    const blockNumberHex = (await rpcCall(evmRpcUrl, 'eth_blockNumber')) as string;
    const sampleZeroBalanceHex = (await rpcCall(evmRpcUrl, 'eth_getBalance', [
      '0x000000000000000000000000000000000000dEaD',
      'latest',
    ])) as string;

    evmResults.ok = true;
    evmResults.rpcUrl = evmRpcUrl;
    evmResults.chainIdHex = chainIdHex;
    evmResults.chainIdDecimal = parseInt(chainIdHex, 16);
    evmResults.matchesExpectedChainId = parseInt(chainIdHex, 16) === evmChainIdExpected;
    evmResults.blockNumberHex = blockNumberHex;
    evmResults.blockNumberDecimal = parseInt(blockNumberHex, 16);
    evmResults.deadAddressBalanceHex = sampleZeroBalanceHex;
    console.log('[EVM JSON-RPC]', evmResults);
  } catch (err) {
    evmResults.ok = false;
    evmResults.rpcUrl = evmRpcUrl;
    evmResults.error = err instanceof Error ? err.message : String(err);
    console.error('[EVM JSON-RPC] FAIL:', evmResults.error);
  }

  // 5. Verify failure reporting when EVM RPC is unreachable (must NOT fake success)
  let deadRpcRejectedProperly = false;
  let deadRpcErrorMsg = '';
  try {
    await rpcCall('http://127.0.0.1:59999', 'eth_chainId');
  } catch (err) {
    deadRpcRejectedProperly = true;
    deadRpcErrorMsg = err instanceof Error ? err.message : String(err);
  }

  sdk.destroy();

  const evidence = {
    timestampUtc: startedAtUtc,
    nodeVersion: process.version,
    sdkMeta,
    sdkHub: {
      nodeVersionOk: sdkNodeVersionError === null,
      nodeVersion: sdkNodeVersion,
      nodeVersionError: sdkNodeVersionError,
      networkStatusOk: sdkNetworkStatusError === null,
      networkStatus: sdkNetworkStatus,
      networkStatusError: sdkNetworkStatusError,
    },
    endpointComparison: {
      docsHubRpc: {
        url: docsHubRpcCheck.url,
        ok: docsHubRpcCheck.ok,
        status: docsHubRpcCheck.status,
        error: docsHubRpcCheck.error,
        networkChainId:
          (docsHubRpcCheck.dataSummary as any)?.result?.node_info?.network ?? null,
        latestBlockHeight:
          (docsHubRpcCheck.dataSummary as any)?.result?.sync_info?.latest_block_height ?? null,
      },
      docsHubRest: {
        url: docsHubRestCheck.url,
        ok: docsHubRestCheck.ok,
        status: docsHubRestCheck.status,
        error: docsHubRestCheck.error,
        networkChainId:
          (docsHubRestCheck.dataSummary as any)?.default_node_info?.network ?? null,
      },
      sdkHubRest: {
        url: sdkHubRestCheck.url,
        ok: sdkHubRestCheck.ok,
        status: sdkHubRestCheck.status,
        error: sdkHubRestCheck.error,
        networkChainId:
          (sdkHubRestCheck.dataSummary as any)?.default_node_info?.network ?? null,
      },
      explorer: {
        url: explorerCheck.url,
        ok: explorerCheck.ok,
        status: explorerCheck.status,
        error: explorerCheck.error,
      },
    },
    evmRpc: evmResults,
    deadRpcErrorHandling: {
      rejectedProperly: deadRpcRejectedProperly,
      errorMessage: deadRpcErrorMsg,
    },
  };

  const outFile = path.resolve(process.cwd(), 'poc/me-sdk-smoke-test/latest-evidence.json');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(evidence, null, 2), 'utf8');
  console.log(`[SAVED] Smoke test evidence written to ${outFile}`);
}

main().catch((err) => {
  console.error('[FATAL]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
