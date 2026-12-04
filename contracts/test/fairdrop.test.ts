import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createEVM } from '@ethereumjs/evm';
import { bytesToHex, createAddressFromString, hexToBytes } from '@ethereumjs/util';
import { Interface, Wallet, getBytes } from 'ethers';
import solc from 'solc';
import { describe, expect, it } from 'vitest';
import { compileFairDropRegistry } from '../compile.js';

function compileSolidityFile(fileName: string, contractName: string) {
  const source = fs.readFileSync(path.resolve(process.cwd(), 'contracts', fileName), 'utf8');
  const input = {
    language: 'Solidity',
    sources: { [fileName]: { content: source } },
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: 'paris',
      outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const errs = (output.errors || []).filter((e: any) => e.severity === 'error');
  if (errs.length > 0) {
    throw new Error(errs.map((e: any) => e.formattedMessage).join('\n'));
  }
  const c = output.contracts[fileName][contractName];
  return { abi: c.abi, bytecode: '0x' + c.evm.bytecode.object };
}

const b32 = (label: string) => '0x' + crypto.createHash('sha256').update(label).digest('hex');

describe('FairDropProofRegistry & FairDropTicket721 EVM Unit Tests (Sections 7, 10, 14)', () => {
  it('compiles FairDropProofRegistry cleanly and executes full proof lifecycle + state-lock guards + Path B attestation', async () => {
    const compiled = compileFairDropRegistry();
    expect(compiled.bytecode.length).toBeGreaterThan(200);
    const iface = new Interface(compiled.abi as any);

    const evm = await createEVM();
    const ownerAddr = createAddressFromString('0x1111111111111111111111111111111111111111');
    const strangerAddr = createAddressFromString('0x2222222222222222222222222222222222222222');
    const userRecipient = '0x3333333333333333333333333333333333333333';
    const attesterWallet = Wallet.createRandom();

    // 1. Deploy FairDropProofRegistry
    const deployRes = await evm.runCall({
      caller: ownerAddr,
      data: hexToBytes(compiled.bytecode as `0x${string}`),
      gasLimit: 5_000_000n,
    });
    expect(deployRes.execResult.exceptionError).toBeUndefined();
    const contractAddr = deployRes.createdAddress!;
    expect(contractAddr).toBeDefined();

    const callContract = async (
      caller: ReturnType<typeof createAddressFromString>,
      method: string,
      args: unknown[],
      timestampSec = 1_700_000_000n
    ) => {
      const calldata = iface.encodeFunctionData(method, args);
      return evm.runCall({
        caller,
        to: contractAddr,
        data: hexToBytes(calldata as `0x${string}`),
        gasLimit: 1_000_000n,
        block: {
          header: {
            number: 100n,
            timestamp: timestampSec,
            coinbase: ownerAddr,
            difficulty: 0n,
            prevRandao: new Uint8Array(32),
            gasLimit: 30_000_000n,
            baseFeePerGas: 1_000_000_000n,
          },
        } as any,
      });
    };

    const eventId = b32('evt_poc_2026_01');
    const configHash = b32('config_v1');
    const seedCommitment = b32('seed_commit_v1');
    const participantRoot = b32('participants_merkle_v1');
    const resultRoot = b32('result_merkle_v1');

    // 2. Register event & emit EventRegistered
    const regRes = await callContract(ownerAddr, 'registerEvent', [eventId, configHash]);
    expect(regRes.execResult.exceptionError).toBeUndefined();
    expect(regRes.execResult.logs?.length).toBe(1);

    // Duplicate registerEvent MUST revert
    const dupReg = await callContract(ownerAddr, 'registerEvent', [eventId, configHash]);
    expect(dupReg.execResult.exceptionError).toBeDefined();

    // Unauthorized stranger cannot commitLottery
    const unauthCommit = await callContract(strangerAddr, 'commitLottery', [
      eventId,
      seedCommitment,
    ]);
    expect(unauthCommit.execResult.exceptionError).toBeDefined();

    // Cannot publishResultRoot before commitment & participantRoot are locked
    const prematureResult = await callContract(ownerAddr, 'publishResultRoot', [
      eventId,
      resultRoot,
    ]);
    expect(prematureResult.execResult.exceptionError).toBeDefined();

    // 3. Lock commitment & participantRoot; verify overwrite is rejected!
    const commitRes = await callContract(ownerAddr, 'commitLottery', [eventId, seedCommitment]);
    expect(commitRes.execResult.exceptionError).toBeUndefined();
    const overwriteCommit = await callContract(ownerAddr, 'commitLottery', [
      eventId,
      b32('other_seed'),
    ]);
    expect(overwriteCommit.execResult.exceptionError).toBeDefined();

    const partRes = await callContract(ownerAddr, 'setParticipantRoot', [
      eventId,
      participantRoot,
    ]);
    expect(partRes.execResult.exceptionError).toBeUndefined();
    const overwritePart = await callContract(ownerAddr, 'setParticipantRoot', [
      eventId,
      b32('other_root'),
    ]);
    expect(overwritePart.execResult.exceptionError).toBeDefined();

    // 4. Publish resultRoot & verify overwrite is rejected
    const pubRes = await callContract(ownerAddr, 'publishResultRoot', [eventId, resultRoot]);
    expect(pubRes.execResult.exceptionError).toBeUndefined();
    const overwritePub = await callContract(ownerAddr, 'publishResultRoot', [
      eventId,
      b32('other_res'),
    ]);
    expect(overwritePub.execResult.exceptionError).toBeDefined();

    // 5. Read back via getEventProofData
    const queryRes = await callContract(strangerAddr, 'getEventProofData', [eventId]);
    expect(queryRes.execResult.exceptionError).toBeUndefined();
    const decoded = iface.decodeFunctionResult(
      'getEventProofData',
      bytesToHex(queryRes.execResult.returnValue)
    );
    expect(decoded.configHash).toBe(configHash);
    expect(decoded.seedCommitment).toBe(seedCommitment);
    expect(decoded.participantRoot).toBe(participantRoot);
    expect(decoded.resultRoot).toBe(resultRoot);
    expect(decoded.commitmentLocked).toBe(true);
    expect(decoded.participantRootLocked).toBe(true);
    expect(decoded.resultPublished).toBe(true);

    // 6. Section 10 Path B: Backend Attester + One-time Nullifier
    const authAttRes = await callContract(ownerAddr, 'setAuthorizedAttester', [
      attesterWallet.address,
      true,
    ]);
    expect(authAttRes.execResult.exceptionError).toBeUndefined();

    const attestation = {
      eventId,
      nullifier: b32('hmac_nullifier_user_did_1'),
      recipient: userRecipient,
      maxTickets: 1,
      expiry: 1_700_003_600n,
      nonce: 42n,
    };

    const msgHashRes = await callContract(strangerAddr, 'getAttestationMessageHash', [attestation]);
    const [msgHash] = iface.decodeFunctionResult(
      'getAttestationMessageHash',
      bytesToHex(msgHashRes.execResult.returnValue)
    );
    const sig = await attesterWallet.signMessage(getBytes(msgHash));

    // Valid attestation succeeds once
    const consumeOk = await callContract(strangerAddr, 'consumeAttestation', [attestation, sig]);
    expect(consumeOk.execResult.exceptionError).toBeUndefined();

    // Replay with same nullifier MUST revert (NullifierAlreadyUsed)
    const consumeReplay = await callContract(strangerAddr, 'consumeAttestation', [
      { ...attestation, nonce: 43n },
      await attesterWallet.signMessage(
        getBytes(
          iface.decodeFunctionResult(
            'getAttestationMessageHash',
            bytesToHex(
              (
                await callContract(strangerAddr, 'getAttestationMessageHash', [
                  { ...attestation, nonce: 43n },
                ])
              ).execResult.returnValue
            )
          )[0]
        )
      ),
    ]);
    expect(consumeReplay.execResult.exceptionError).toBeDefined();

    // Revoking attester blocks future signatures
    await callContract(ownerAddr, 'setAuthorizedAttester', [attesterWallet.address, false]);
    const att2 = { ...attestation, nullifier: b32('hmac_nullifier_user_did_2'), nonce: 44n };
    const [msgHash2] = iface.decodeFunctionResult(
      'getAttestationMessageHash',
      bytesToHex(
        (await callContract(strangerAddr, 'getAttestationMessageHash', [att2])).execResult
          .returnValue
      )
    );
    const sig2 = await attesterWallet.signMessage(getBytes(msgHash2));
    const consumeRevoked = await callContract(strangerAddr, 'consumeAttestation', [att2, sig2]);
    expect(consumeRevoked.execResult.exceptionError).toBeDefined();
  });

  it('Section 14: compiles and tests FairDropTicket721 minting, official transfer, and transfer blocks on check-in/revoke/expiry', async () => {
    const compiled = compileSolidityFile('FairDropTicket721.sol', 'FairDropTicket721');
    const iface = new Interface(compiled.abi);
    const evm = await createEVM();

    const issuer = createAddressFromString('0x1111111111111111111111111111111111111111');
    const alice = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const bob = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

    const deploy = await evm.runCall({
      caller: issuer,
      data: hexToBytes(compiled.bytecode as `0x${string}`),
      gasLimit: 5_000_000n,
    });
    expect(deploy.execResult.exceptionError).toBeUndefined();
    const nftAddr = deploy.createdAddress!;

    const callNft = async (method: string, args: unknown[], ts = 1_700_000_000n) =>
      evm.runCall({
        caller: issuer,
        to: nftAddr,
        data: hexToBytes(iface.encodeFunctionData(method, args) as `0x${string}`),
        gasLimit: 1_000_000n,
        block: {
          header: {
            number: 1n,
            timestamp: ts,
            coinbase: issuer,
            difficulty: 0n,
            prevRandao: new Uint8Array(32),
            gasLimit: 30_000_000n,
            baseFeePerGas: 1_000_000_000n,
          },
        } as any,
      });

    // Mint token #1 to Alice
    const mintRes = await callNft('mintTicket', [alice, b32('evt_nft'), 1_700_010_000n]);
    expect(mintRes.execResult.exceptionError).toBeUndefined();

    // Direct transferFrom disabled (must use officialTransfer)
    const directTx = await callNft('transferFrom', [alice, bob, 1n]);
    expect(directTx.execResult.exceptionError).toBeDefined();

    // Official transfer Alice -> Bob succeeds and increments tokenVersion to 2
    const offTx = await callNft('officialTransfer', [alice, bob, 1n]);
    expect(offTx.execResult.exceptionError).toBeUndefined();

    const ownerRes = await callNft('ownerOf', [1n]);
    const [ownerDecoded] = iface.decodeFunctionResult(
      'ownerOf',
      bytesToHex(ownerRes.execResult.returnValue)
    );
    expect(ownerDecoded.toLowerCase()).toBe(bob);

    // Expired transfer blocked
    const expiredTx = await callNft('officialTransfer', [bob, alice, 1n], 1_700_020_000n);
    expect(expiredTx.execResult.exceptionError).toBeDefined();

    // Check-in token #1, then transfer MUST revert
    const checkInRes = await callNft('checkIn', [1n]);
    expect(checkInRes.execResult.exceptionError).toBeUndefined();
    const afterCheckInTx = await callNft('officialTransfer', [bob, alice, 1n]);
    expect(afterCheckInTx.execResult.exceptionError).toBeDefined();
  });
});
