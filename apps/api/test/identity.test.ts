import crypto from 'node:crypto';
import { createEVM } from '@ethereumjs/evm';
import { createAddressFromString, hexToBytes } from '@ethereumjs/util';
import { MeIdAdapterError, MeSdkIdentityAdapter } from '@fairdrop/me-sdk-adapter';
import { Interface, Wallet, keccak256, toUtf8Bytes } from 'ethers';
import { describe, expect, it } from 'vitest';
import { compileFairDropRegistry } from '../../../contracts/compile.js';
import { loadApiConfig } from '../src/config.js';
import { buildServer } from '../src/server.js';
import { AttesterService } from '../src/services/attester.js';

const b32 = (label: string) =>
  ('0x' + crypto.createHash('sha256').update(label).digest('hex')) as `0x${string}`;

describe('M4 Identity API & AttesterService -> FairDropProofRegistry v1 E2E', () => {
  it('returns explicit DEMO flag in demo mode and 503 on network error (never false NOT_BOUND)', async () => {
    const config = loadApiConfig({ NODE_ENV: 'test', ME_ID_MODE: 'demo' });
    const app = await buildServer({ config });

    const demoRes = await app.inject({
      method: 'POST',
      url: '/api/identity/me-id/verify',
      payload: {
        address: '0x1111111111111111111111111111111111111111',
        addressType: 'eth',
      },
    });
    expect(demoRes.statusCode).toBe(200);
    expect(demoRes.json().isDemo).toBe(true);
    expect(demoRes.json().source).toBe('DEMO');
    await app.close();

    // Test 503 when adapter throws NETWORK_ERROR
    const failingAdapter = {
      verifyByAddressOrSubAccount: async () => {
        throw new MeIdAdapterError('NETWORK_ERROR', 'RPC unreachable');
      },
    } as unknown as MeSdkIdentityAdapter;

    const app2 = await buildServer({
      config: loadApiConfig({ NODE_ENV: 'test', ME_ID_MODE: 'sdk' }),
      identityAdapter: failingAdapter,
    });
    const errRes = await app2.inject({
      method: 'POST',
      url: '/api/identity/me-id/verify',
      payload: {
        address: '0x1111111111111111111111111111111111111111',
        addressType: 'eth',
      },
    });
    expect(errRes.statusCode).toBe(503);
    expect(errRes.json().eligible).toBe(false);
    expect(errRes.json().error).toBe('NETWORK_ERROR');
    await app2.close();
  });

  it('signs EIP-712 attestation via AttesterService and consumes it on FairDropProofRegistry v1', async () => {
    const compiled = compileFairDropRegistry();
    const iface = new Interface(compiled.abi as any);
    const evm = await createEVM();
    const evmChainId = Number(evm.common.chainId());

    const admin = createAddressFromString('0x1111111111111111111111111111111111111111');
    const attesterWallet = Wallet.createRandom();

    const deploy = await evm.runCall({
      caller: admin,
      data: hexToBytes(compiled.bytecode as `0x${string}`),
      gasLimit: 8_000_000n,
    });
    const contractAddr = deploy.createdAddress!;

    const nowSec = 1_700_000_500n;
    const callRegistry = async (method: string, args: unknown[]) =>
      evm.runCall({
        caller: admin,
        to: contractAddr,
        data: hexToBytes(iface.encodeFunctionData(method, args) as `0x${string}`),
        gasLimit: 1_500_000n,
        block: {
          header: {
            number: 10n,
            timestamp: nowSec,
            coinbase: admin,
            difficulty: 0n,
            prevRandao: new Uint8Array(32),
            gasLimit: 30_000_000n,
            baseFeePerGas: 1_000_000_000n,
          },
        } as any,
      });

    const eventId = b32('evt_attester_e2e');
    await callRegistry('registerEvent', [eventId, b32('cfg'), nowSec - 100n, nowSec + 1000n]);
    await callRegistry('grantRole', [keccak256(toUtf8Bytes('ATTESTER_ROLE')), attesterWallet.address]);

    const attesterService = new AttesterService({
      privateKey: attesterWallet.privateKey,
      signerKeyId: 'attester-v1',
      chainId: evmChainId,
      verifyingContract: contractAddr.toString(),
    });

    const issued = await attesterService.issueAttestation({
      eventIdBytes32: eventId,
      participantNullifier: b32('participant_nullifier_e2e'),
      subjectAddress: '0x4444444444444444444444444444444444444444',
      purpose: 'EVENT_REGISTRATION',
      maxTickets: 2,
      nowSec: Number(nowSec),
    });

    const consumeOk = await callRegistry('consumeAttestation', [issued.message, issued.signature]);
    expect(consumeOk.execResult.exceptionError).toBeUndefined();

    // Replay MUST revert
    const replay = await callRegistry('consumeAttestation', [issued.message, issued.signature]);
    expect(replay.execResult.exceptionError).toBeDefined();
  });
});
