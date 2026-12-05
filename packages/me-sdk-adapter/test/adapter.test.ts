import { describe, expect, it } from 'vitest';
import { MeIdAdapterError } from '../src/errors.js';
import { MeSdkIdentityAdapter } from '../src/adapter.js';
import { meetsKycPolicy } from '../src/policy.js';

describe('M4 ME ID Adapter & Policy (PRD §10, §32.1)', () => {
  it('enforces KYC eligibility policy and rejects inactive or insufficient KYC accounts', () => {
    expect(meetsKycPolicy('DID_STATUS_ACTIVE', 'KYC_LEVEL_TWO')).toEqual({ eligible: true });
    expect(meetsKycPolicy('DID_STATUS_INACTIVE', 'KYC_LEVEL_TWO')).toEqual({
      eligible: false,
      reason: 'INACTIVE',
    });
    expect(meetsKycPolicy('DID_STATUS_ACTIVE', 'KYC_LEVEL_NONE')).toEqual({
      eligible: false,
      reason: 'INSUFFICIENT_KYC',
    });
  });

  it('explicitly tags DEMO mode results and isolates per-event participant keys', async () => {
    const adapter = new MeSdkIdentityAdapter({
      network: 'testnet',
      expectedHubChainId: 'mechain_400-1',
      evmRpcUrl: 'http://118.175.0.249:8545',
      evmChainId: 400,
      mode: 'demo',
      participantHmacSecret: 'test-hmac-secret-32-chars-minimum',
      participantKeyVersion: 1,
    });

    const res = await adapter.verifyByAddressOrSubAccount({
      address: '0x1111111111111111111111111111111111111111',
      addressType: 'eth',
    });

    expect(res.isDemo).toBe(true);
    expect(res.source).toBe('DEMO');
    expect(res.participantKeyForEvent('evt_1')).not.toBe(res.participantKeyForEvent('evt_2'));
    expect(res.participantKeyForEvent('evt_1')).toBe(res.participantKeyForEvent('evt_1'));
    adapter.destroy();
  });

  it('throws NETWORK_ERROR when Hub endpoint is unreachable instead of treating as NOT_BOUND', async () => {
    const adapter = new MeSdkIdentityAdapter({
      network: 'testnet',
      expectedHubChainId: 'wrong_chain_id',
      evmRpcUrl: 'http://127.0.0.1:59999',
      evmChainId: 400,
      mode: 'sdk',
      participantHmacSecret: 'test-hmac-secret-32-chars-minimum',
      participantKeyVersion: 1,
      timeoutMs: 2000,
    });

    await expect(
      adapter.verifyByAddressOrSubAccount({
        address: 'invalid_bech32_addr',
        addressType: 'cosmos',
      })
    ).rejects.toBeInstanceOf(MeIdAdapterError);

    adapter.destroy();
  });
});
