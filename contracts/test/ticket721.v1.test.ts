import crypto from 'node:crypto';
import { createEVM } from '@ethereumjs/evm';
import { bytesToHex, createAddressFromString, hexToBytes } from '@ethereumjs/util';
import { Interface } from 'ethers';
import { describe, expect, it } from 'vitest';
import { compileFairDropTicket721 } from '../compile.js';

const b32 = (label: string) => '0x' + crypto.createHash('sha256').update(label).digest('hex');

describe('FairDropTicket721 v1 (OpenZeppelin ERC-721 + Controlled Official Transfer)', () => {
  it('supports ERC-721 interface, officialTransfer, and blocks direct transferFrom and post-checkIn/revoke/expiry transfers', async () => {
    const compiled = compileFairDropTicket721();
    const iface = new Interface(compiled.abi as any);
    const evm = await createEVM();

    const issuer = createAddressFromString('0x1111111111111111111111111111111111111111');
    const aliceAddr = createAddressFromString('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    const alice = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const bob = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

    const deploy = await evm.runCall({
      caller: issuer,
      data: hexToBytes(compiled.bytecode as `0x${string}`),
      gasLimit: 8_000_000n,
    });
    expect(deploy.execResult.exceptionError).toBeUndefined();
    const nftAddr = deploy.createdAddress!;

    const callNft = async (
      caller: ReturnType<typeof createAddressFromString>,
      method: string,
      args: unknown[],
      ts = 1_700_000_000n
    ) =>
      evm.runCall({
        caller,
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

    // Supports ERC-721 (0x80ac58cd)
    const supports721 = await callNft(issuer, 'supportsInterface', ['0x80ac58cd']);
    const [is721] = iface.decodeFunctionResult(
      'supportsInterface',
      bytesToHex(supports721.execResult.returnValue)
    );
    expect(is721).toBe(true);

    // Mint ticket #1 to Alice
    const mintRes = await callNft(issuer, 'mintTicket', [alice, b32('evt_721'), 1_700_010_000n]);
    expect(mintRes.execResult.exceptionError).toBeUndefined();

    // Direct transferFrom by Alice blocked when officialTransferOnly is true
    const directRes = await callNft(aliceAddr, 'transferFrom', [alice, bob, 1n]);
    expect(directRes.execResult.exceptionError).toBeDefined();

    // Official transfer Alice -> Bob succeeds and increments tokenVersion
    const offRes = await callNft(issuer, 'officialTransfer', [alice, bob, 1n]);
    expect(offRes.execResult.exceptionError).toBeUndefined();

    const ownerRes = await callNft(issuer, 'ownerOf', [1n]);
    const [ownerDecoded] = iface.decodeFunctionResult(
      'ownerOf',
      bytesToHex(ownerRes.execResult.returnValue)
    );
    expect(ownerDecoded.toLowerCase()).toBe(bob);

    const infoRes = await callNft(issuer, 'ticketInfo', [1n]);
    const infoDecoded = iface.decodeFunctionResult(
      'ticketInfo',
      bytesToHex(infoRes.execResult.returnValue)
    );
    expect(infoDecoded.tokenVersion).toBe(2n);

    // Expired transfer blocked
    const expRes = await callNft(
      issuer,
      'officialTransfer',
      [bob, alice, 1n],
      1_700_020_000n
    );
    expect(expRes.execResult.exceptionError).toBeDefined();

    // Check-in blocks subsequent transfer
    expect((await callNft(issuer, 'checkIn', [1n])).execResult.exceptionError).toBeUndefined();
    expect(
      (await callNft(issuer, 'officialTransfer', [bob, alice, 1n])).execResult.exceptionError
    ).toBeDefined();

    // Mint ticket #2, revoke, then transfer blocked
    expect(
      (await callNft(issuer, 'mintTicket', [alice, b32('evt_721'), 1_700_010_000n])).execResult
        .exceptionError
    ).toBeUndefined();
    expect((await callNft(issuer, 'revoke', [2n])).execResult.exceptionError).toBeUndefined();
    expect(
      (await callNft(issuer, 'officialTransfer', [alice, bob, 2n])).execResult.exceptionError
    ).toBeDefined();
  });
});
