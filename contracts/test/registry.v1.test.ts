import crypto from 'node:crypto';
import { createEVM } from '@ethereumjs/evm';
import { bytesToHex, createAddressFromString, hexToBytes } from '@ethereumjs/util';
import {
  ATTESTATION_EIP712_TYPES,
  FAIRDROP_EIP712_DOMAIN_NAME,
  FAIRDROP_EIP712_DOMAIN_VERSION,
  type Eip712AttestationMessage,
} from '@fairdrop/shared';
import { Interface, Wallet, keccak256, toUtf8Bytes } from 'ethers';
import { describe, expect, it } from 'vitest';
import { compileFairDropRegistry } from '../compile.js';

const b32 = (label: string) =>
  ('0x' + crypto.createHash('sha256').update(label).digest('hex')) as `0x${string}`;

describe('FairDropProofRegistry v1 (EIP-712, AccessControl, Registration Window, Anchor)', () => {
  it('enforces full lifecycle, state locks, anchorRecord, and EIP-712 Attestation security checks', async () => {
    const compiled = compileFairDropRegistry();
    expect(compiled.bytecode.length).toBeGreaterThan(200);
    const iface = new Interface(compiled.abi as any);

    const evm = await createEVM();
    const evmChainId = Number(evm.common.chainId());

    const adminAddr = createAddressFromString('0x1111111111111111111111111111111111111111');
    const strangerAddr = createAddressFromString('0x2222222222222222222222222222222222222222');
    const subjectAddr = '0x3333333333333333333333333333333333333333' as const;
    const attesterWallet = Wallet.createRandom();

    const deployRes = await evm.runCall({
      caller: adminAddr,
      data: hexToBytes(compiled.bytecode as `0x${string}`),
      gasLimit: 8_000_000n,
    });
    expect(deployRes.execResult.exceptionError).toBeUndefined();
    const contractAddr = deployRes.createdAddress!;
    const contractHex = contractAddr.toString();

    const callContract = async (
      caller: ReturnType<typeof createAddressFromString>,
      method: string,
      args: unknown[],
      timestampSec = 1_700_000_500n
    ) => {
      const calldata = iface.encodeFunctionData(method, args);
      return evm.runCall({
        caller,
        to: contractAddr,
        data: hexToBytes(calldata as `0x${string}`),
        gasLimit: 1_500_000n,
        block: {
          header: {
            number: 100n,
            timestamp: timestampSec,
            coinbase: adminAddr,
            difficulty: 0n,
            prevRandao: new Uint8Array(32),
            gasLimit: 30_000_000n,
            baseFeePerGas: 1_000_000_000n,
          },
        } as any,
      });
    };

    const eventId = b32('evt_v1_001');
    const configHash = b32('config_v1');
    const opensAt = 1_700_000_100n;
    const closesAt = 1_700_001_000n;

    // 1. Invalid registration window rejected
    const badWindow = await callContract(adminAddr, 'registerEvent', [
      eventId,
      configHash,
      closesAt,
      opensAt,
    ]);
    expect(badWindow.execResult.exceptionError).toBeDefined();

    // 2. Register event & reject duplicate
    const regOk = await callContract(adminAddr, 'registerEvent', [
      eventId,
      configHash,
      opensAt,
      closesAt,
    ]);
    expect(regOk.execResult.exceptionError).toBeUndefined();
    const dupReg = await callContract(adminAddr, 'registerEvent', [
      eventId,
      configHash,
      opensAt,
      closesAt,
    ]);
    expect(dupReg.execResult.exceptionError).toBeDefined();

    // 3. Commit, ParticipantRoot, ResultRoot & lock enforcement
    const seedCommit = b32('seed_commit_v1');
    const partRoot = b32('part_root_v1');
    const resRoot = b32('res_root_v1');

    expect((await callContract(strangerAddr, 'commitLottery', [eventId, seedCommit])).execResult.exceptionError).toBeDefined();
    expect((await callContract(adminAddr, 'publishResultRoot', [eventId, resRoot])).execResult.exceptionError).toBeDefined();

    expect((await callContract(adminAddr, 'commitLottery', [eventId, seedCommit])).execResult.exceptionError).toBeUndefined();
    expect((await callContract(adminAddr, 'commitLottery', [eventId, b32('other')])).execResult.exceptionError).toBeDefined();

    expect((await callContract(adminAddr, 'setParticipantRoot', [eventId, partRoot])).execResult.exceptionError).toBeUndefined();
    expect((await callContract(adminAddr, 'setParticipantRoot', [eventId, b32('other')])).execResult.exceptionError).toBeDefined();

    expect((await callContract(adminAddr, 'publishResultRoot', [eventId, resRoot])).execResult.exceptionError).toBeUndefined();
    expect((await callContract(adminAddr, 'publishResultRoot', [eventId, b32('other')])).execResult.exceptionError).toBeDefined();

    // 4. anchorRecord (FastPass batch root / ticket summary)
    const fastPassType = keccak256(toUtf8Bytes('FASTPASS_QUEUE_ROOT'));
    const batchHash = b32('queue_batch_1');
    const anchorOk = await callContract(adminAddr, 'anchorRecord', [
      eventId,
      fastPassType,
      batchHash,
    ]);
    expect(anchorOk.execResult.exceptionError).toBeUndefined();

    // 5. Grant ATTESTER_ROLE & test EIP-712 Attestation
    const attesterRole = keccak256(toUtf8Bytes('ATTESTER_ROLE'));
    const grantRes = await callContract(adminAddr, 'grantRole', [
      attesterRole,
      attesterWallet.address,
    ]);
    expect(grantRes.execResult.exceptionError).toBeUndefined();

    const domain = {
      name: FAIRDROP_EIP712_DOMAIN_NAME,
      version: FAIRDROP_EIP712_DOMAIN_VERSION,
      chainId: evmChainId,
      verifyingContract: contractHex,
    };

    const purposeReg = keccak256(toUtf8Bytes('EVENT_REGISTRATION')) as `0x${string}`;
    const baseMsg: Eip712AttestationMessage = {
      eventId,
      participantNullifier: b32('nullifier_user_1'),
      subjectAddress: subjectAddr,
      purpose: purposeReg,
      maxTickets: 2,
      issuedAt: 1_700_000_200n,
      expiresAt: 1_700_000_900n,
      nonce: 1n,
      schemaVersion: 1,
    };

    const sigValid = await attesterWallet.signTypedData(
      domain,
      ATTESTATION_EIP712_TYPES as any,
      baseMsg
    );

    // Before registration opens -> MUST revert
    const tooEarly = await callContract(
      strangerAddr,
      'consumeAttestation',
      [baseMsg, sigValid],
      1_700_000_050n
    );
    expect(tooEarly.execResult.exceptionError).toBeDefined();

    // After registration closes -> MUST revert
    const tooLate = await callContract(
      strangerAddr,
      'consumeAttestation',
      [baseMsg, sigValid],
      1_700_001_500n
    );
    expect(tooLate.execResult.exceptionError).toBeDefined();

    // Wrong chainId in signature -> MUST revert
    const wrongChainSig = await attesterWallet.signTypedData(
      { ...domain, chainId: evmChainId + 999 },
      ATTESTATION_EIP712_TYPES as any,
      baseMsg
    );
    const wrongChainRes = await callContract(
      strangerAddr,
      'consumeAttestation',
      [baseMsg, wrongChainSig],
      1_700_000_500n
    );
    expect(wrongChainRes.execResult.exceptionError).toBeDefined();

    // Wrong verifyingContract in signature -> MUST revert
    const wrongContractSig = await attesterWallet.signTypedData(
      { ...domain, verifyingContract: '0x9999999999999999999999999999999999999999' },
      ATTESTATION_EIP712_TYPES as any,
      baseMsg
    );
    const wrongContractRes = await callContract(
      strangerAddr,
      'consumeAttestation',
      [baseMsg, wrongContractSig],
      1_700_000_500n
    );
    expect(wrongContractRes.execResult.exceptionError).toBeDefined();

    // Valid attestation within window succeeds
    const okRes = await callContract(
      strangerAddr,
      'consumeAttestation',
      [baseMsg, sigValid],
      1_700_000_500n
    );
    expect(okRes.execResult.exceptionError).toBeUndefined();

    // Replay same nullifier (even with new nonce & valid sig) MUST revert
    const replayMsg = { ...baseMsg, nonce: 2n };
    const replaySig = await attesterWallet.signTypedData(
      domain,
      ATTESTATION_EIP712_TYPES as any,
      replayMsg
    );
    const replayRes = await callContract(
      strangerAddr,
      'consumeAttestation',
      [replayMsg, replaySig],
      1_700_000_500n
    );
    expect(replayRes.execResult.exceptionError).toBeDefined();

    // Revoking ATTESTER_ROLE immediately rejects previously valid signatures
    await callContract(adminAddr, 'revokeRole', [attesterRole, attesterWallet.address]);
    const postRevokeMsg = {
      ...baseMsg,
      participantNullifier: b32('nullifier_user_2'),
      nonce: 3n,
    };
    const postRevokeSig = await attesterWallet.signTypedData(
      domain,
      ATTESTATION_EIP712_TYPES as any,
      postRevokeMsg
    );
    const postRevokeRes = await callContract(
      strangerAddr,
      'consumeAttestation',
      [postRevokeMsg, postRevokeSig],
      1_700_000_500n
    );
    expect(postRevokeRes.execResult.exceptionError).toBeDefined();

    // Verify getEventProofData returns all v1 fields
    const queryRes = await callContract(strangerAddr, 'getEventProofData', [eventId]);
    expect(queryRes.execResult.exceptionError).toBeUndefined();
    const decoded = iface.decodeFunctionResult(
      'getEventProofData',
      bytesToHex(queryRes.execResult.returnValue)
    );
    expect(decoded.registrationOpensAt).toBe(opensAt);
    expect(decoded.registrationClosesAt).toBe(closesAt);
    expect(decoded.resultRoot).toBe(resRoot);
  });
});
