import { MeSdkIdentityAdapter } from '@fairdrop/me-sdk-adapter';

/**
 * ME ID adapter for tests: every wallet resolves to an ACTIVE (demo-tagged) ME ID, so test users can
 * satisfy requireMeId without the network. `aliases` maps several wallets to one ME ID.
 */
export function verifiedMeIdAdapter(aliases: Record<string, string> = {}): MeSdkIdentityAdapter {
  return new MeSdkIdentityAdapter({
    network: 'testnet',
    expectedHubChainId: 'mechain_400-1',
    evmRpcUrl: 'http://127.0.0.1:1',
    evmChainId: 400,
    mode: 'demo',
    demoAliases: Object.fromEntries(Object.entries(aliases).map(([k, v]) => [k.toLowerCase(), v])),
    participantHmacSecret: 'test-hmac-secret-32-chars-minimum',
    participantKeyVersion: 1,
  });
}
