import { describe, expect, it } from 'vitest';
import {
  MeIdAdapterError,
  MeSdkIdentityAdapter,
  ME_REST_MAIN_ACCOUNT_PATH,
  ME_REST_SUB_ACCOUNT_PATH,
  evmToMeAddress,
  meToEvmAddress,
  type MeIdAdapterConfig,
} from '../src/index.js';

// Real pair observed on ME testnet (sister project decision D-015): DID 1788228745701 has this ETH sub-account.
const SUB_HEX = '0x277c6db71ed51c59bba07452cd8d4b9fa26ba9b4';
const SUB_ME = 'me1ya7xmdc765w9nwaqw3fvmr2tn73xh2d5f3vyrc';
const INFO = {
  did: '1788228745701',
  address: 'me1q6r9892hl6dn88zhed8rt5d2rrysa84fltnx5p',
  status: 'DID_STATUS_ACTIVE',
  kycLevel: 'KYC_LEVEL_TWO',
  sub_account: SUB_ME,
};
const BASE = 'http://node.test:1317';

type Reply = { status: number; body: unknown } | Error;
function fakeFetch(byPath: Record<string, Reply>) {
  const calls: URL[] = [];
  const fn = async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url);
    const r = byPath[url.pathname] ?? { status: 501, body: { code: 12, message: 'Not Implemented' } };
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body), {
      status: r.status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fn: fn as typeof fetch, calls };
}
const found = { status: 200, body: { info: INFO } };
const subMissing = { status: 500, body: { code: 13, message: 'failed to get DID by sub-account', details: [] } };
const didMissing = { status: 500, body: { code: 2, message: 'codespace did code 111: DID not found', details: [] } };

function restAdapter(fetchFn: typeof fetch, extra: Partial<MeIdAdapterConfig> = {}) {
  return new MeSdkIdentityAdapter({
    network: 'testnet',
    expectedHubChainId: 'mechain_400-1',
    evmRpcUrl: 'http://127.0.0.1:1',
    evmChainId: 400,
    mode: 'rest',
    restUrl: BASE,
    fetchFn,
    participantHmacSecret: 'test-hmac-secret-32-chars-minimum',
    participantKeyVersion: 1,
    ...extra,
  });
}

describe('bech32 address conversion', () => {
  it('encodes the same 20 bytes as me1… and round-trips (testnet pair)', () => {
    expect(evmToMeAddress(SUB_HEX)).toBe(SUB_ME);
    expect(evmToMeAddress(SUB_HEX.toUpperCase().replace('0X', '0x'))).toBe(SUB_ME);
    expect(meToEvmAddress(SUB_ME)).toBe(SUB_HEX);
    expect(() => evmToMeAddress('0x1234')).toThrow();
    expect(() => meToEvmAddress('me1ya7xmdc765w9nwaqw3fvmr2tn73xh2d5f3vyrq')).toThrow(/checksum/);
  });
});

describe('ME_ID_MODE=rest (no SDK)', () => {
  it('finds the ME ID through the ETH sub-account using the me1 form of the wallet', async () => {
    const f = fakeFetch({ [ME_REST_SUB_ACCOUNT_PATH]: found });
    const res = await restAdapter(f.fn).verifyByAddressOrSubAccount({ address: SUB_HEX, addressType: 'eth' });
    expect(res).toMatchObject({ eligible: true, isDemo: false, source: 'ME_REST', verificationStatus: 'ACTIVE', kycLevel: 'KYC_LEVEL_TWO' });
    expect(res.mainAddress).toBe(INFO.address);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].origin + f.calls[0].pathname).toBe(BASE + ME_REST_SUB_ACCOUNT_PATH);
    expect(f.calls[0].searchParams.get('sub_account')).toBe(SUB_ME);
  });

  it('derives the same didReferenceHash / participant key whichever account (sub or main) is used', async () => {
    const viaSub = await restAdapter(fakeFetch({ [ME_REST_SUB_ACCOUNT_PATH]: found }).fn).verifyByAddressOrSubAccount({
      address: SUB_HEX,
      addressType: 'eth',
    });
    const viaMain = await restAdapter(fakeFetch({ [ME_REST_MAIN_ACCOUNT_PATH]: found }).fn).verifyByAddressOrSubAccount({
      address: INFO.address,
      addressType: 'cosmos',
    });
    expect(viaSub.didReferenceHash).toBe(viaMain.didReferenceHash);
    expect(viaSub.participantKeyForEvent('evt')).toBe(viaMain.participantKeyForEvent('evt'));
  });

  it('falls back to the main-account lookup when the wallet is not a sub-account', async () => {
    const f = fakeFetch({ [ME_REST_SUB_ACCOUNT_PATH]: subMissing, [ME_REST_MAIN_ACCOUNT_PATH]: found });
    const res = await restAdapter(f.fn).verifyByAddressOrSubAccount({ address: SUB_HEX, addressType: 'eth' });
    expect(res.eligible).toBe(true);
    expect(f.calls.map((u) => u.pathname)).toEqual([ME_REST_SUB_ACCOUNT_PATH, ME_REST_MAIN_ACCOUNT_PATH]);
    expect(f.calls[1].searchParams.get('address')).toBe(SUB_ME);
  });

  it('reports NOT_BOUND when both lookups say not found, or a 200 has no info.did', async () => {
    const f = fakeFetch({ [ME_REST_SUB_ACCOUNT_PATH]: subMissing, [ME_REST_MAIN_ACCOUNT_PATH]: didMissing });
    await expect(
      restAdapter(f.fn).verifyByAddressOrSubAccount({ address: SUB_HEX, addressType: 'eth' })
    ).rejects.toMatchObject({ code: 'NOT_BOUND' });
    const empty = fakeFetch({
      [ME_REST_SUB_ACCOUNT_PATH]: { status: 200, body: { info: null } },
      [ME_REST_MAIN_ACCOUNT_PATH]: { status: 200, body: {} },
    });
    await expect(
      restAdapter(empty.fn).verifyByAddressOrSubAccount({ address: SUB_HEX, addressType: 'eth' })
    ).rejects.toMatchObject({ code: 'NOT_BOUND' });
  });

  it('accepts only DID_STATUS_ACTIVE and applies the KYC policy', async () => {
    const inactive = fakeFetch({
      [ME_REST_SUB_ACCOUNT_PATH]: { status: 200, body: { info: { ...INFO, status: 'DID_STATUS_DEACTIVATED' } } },
      [ME_REST_MAIN_ACCOUNT_PATH]: found,
    });
    await expect(
      restAdapter(inactive.fn).verifyByAddressOrSubAccount({ address: SUB_HEX, addressType: 'eth' })
    ).rejects.toMatchObject({ code: 'INACTIVE' });
    expect(inactive.calls).toHaveLength(1);

    const noKyc = fakeFetch({
      [ME_REST_SUB_ACCOUNT_PATH]: { status: 200, body: { info: { ...INFO, kycLevel: 'KYC_LEVEL_NONE' } } },
    });
    await expect(
      restAdapter(noKyc.fn).verifyByAddressOrSubAccount({ address: SUB_HEX, addressType: 'eth' })
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_KYC' });
  });

  it('throws NETWORK_ERROR on outages instead of NOT_BOUND', async () => {
    for (const reply of [
      new TypeError('fetch failed'),
      { status: 502, body: { message: 'bad gateway' } },
    ] as Reply[]) {
      const f = fakeFetch({ [ME_REST_SUB_ACCOUNT_PATH]: reply });
      const err = await restAdapter(f.fn)
        .verifyByAddressOrSubAccount({ address: SUB_HEX, addressType: 'eth' })
        .catch((e) => e);
      expect(err).toBeInstanceOf(MeIdAdapterError);
      expect(err.code).toBe('NETWORK_ERROR');
    }
    // 501 Not Implemented = wrong node / module missing
    const gone = fakeFetch({});
    await expect(
      restAdapter(gone.fn).verifyByAddressOrSubAccount({ address: SUB_HEX, addressType: 'eth' })
    ).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });

  it('rejects malformed addresses without any network call', async () => {
    const f = fakeFetch({});
    await expect(
      restAdapter(f.fn).verifyByAddressOrSubAccount({ address: 'not-an-address', addressType: 'cosmos' })
    ).rejects.toMatchObject({ code: 'INVALID_ADDRESS' });
    await expect(
      restAdapter(f.fn).verifyByAddressOrSubAccount({ address: '0x1234', addressType: 'eth' })
    ).rejects.toMatchObject({ code: 'INVALID_ADDRESS' });
    expect(f.calls).toHaveLength(0);
  });

  it('checks the hub network id over REST', async () => {
    const f = fakeFetch({
      '/cosmos/base/tendermint/v1beta1/node_info': { status: 200, body: { default_node_info: { network: 'mechain_400-1' } } },
      '/cosmos/base/tendermint/v1beta1/blocks/latest': { status: 200, body: { block: { header: { height: '42' } } } },
    });
    await expect(restAdapter(f.fn).assertHubNetworkMatches()).resolves.toEqual({ networkId: 'mechain_400-1', blockHeight: '42' });
    await expect(
      restAdapter(f.fn, { expectedHubChainId: 'other' }).assertHubNetworkMatches()
    ).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });
});

describe('demo mode aliases', () => {
  it('maps several wallets to one demo DID so they share participant keys', async () => {
    const adapter = new MeSdkIdentityAdapter({
      network: 'testnet',
      expectedHubChainId: 'mechain_400-1',
      evmRpcUrl: 'http://127.0.0.1:1',
      evmChainId: 400,
      mode: 'demo',
      demoAliases: { '0x1111111111111111111111111111111111111111': 'alice', '0x4444444444444444444444444444444444444444': 'alice' },
      participantHmacSecret: 'test-hmac-secret-32-chars-minimum',
      participantKeyVersion: 1,
    });
    const a = await adapter.verifyByAddressOrSubAccount({ address: '0x1111111111111111111111111111111111111111', addressType: 'eth' });
    const b = await adapter.verifyByAddressOrSubAccount({ address: '0x4444444444444444444444444444444444444444', addressType: 'eth' });
    const c = await adapter.verifyByAddressOrSubAccount({ address: '0x2222222222222222222222222222222222222222', addressType: 'eth' });
    expect(a.didReferenceHash).toBe(b.didReferenceHash);
    expect(c.didReferenceHash).not.toBe(a.didReferenceHash);
  });
});

// Optional live smoke against the ME testnet REST. Never fails the suite on network problems:
// it only runs with ME_LIVE=1 and skips its assertions if the node cannot be reached.
describe.runIf(process.env.ME_LIVE === '1')('ME_ID_MODE=rest live smoke (ME_LIVE=1)', () => {
  it('resolves the known testnet sub-account', async () => {
    const adapter = new MeSdkIdentityAdapter({
      network: 'testnet',
      expectedHubChainId: 'mechain_400-1',
      evmRpcUrl: 'http://127.0.0.1:1',
      evmChainId: 400,
      mode: 'rest',
      restUrl: process.env.ME_HUB_REST ?? 'https://beta-hub-1317.explorer-testnet.me',
      participantHmacSecret: 'test-hmac-secret-32-chars-minimum',
      participantKeyVersion: 1,
    });
    try {
      const res = await adapter.verifyByAddressOrSubAccount({ address: SUB_HEX, addressType: 'eth' });
      expect(res.source).toBe('ME_REST');
    } catch (err) {
      if (err instanceof MeIdAdapterError && err.code === 'NETWORK_ERROR') return;
      throw err;
    }
  });
});
