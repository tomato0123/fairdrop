import crypto from 'node:crypto';
import path from 'node:path';
import { createEVM } from '@ethereumjs/evm';
import {
  bytesToHex,
  createAccount,
  createAddressFromString,
  hexToBytes,
  type Address,
} from '@ethereumjs/util';
import { BaseWallet, Interface, Wallet, keccak256, parseEther, toUtf8Bytes } from 'ethers';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  compileFairDropEscrow,
  compileSolidityContract,
  type CompiledContract,
} from '../compile.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const b32 = (label: string) =>
  ('0x' + crypto.createHash('sha256').update(label).digest('hex')) as `0x${string}`;

const REGISTRATION_EIP712_TYPES = {
  Registration: [
    { name: 'eventId', type: 'bytes32' },
    { name: 'nullifier', type: 'bytes32' },
    { name: 'account', type: 'address' },
    { name: 'expiry', type: 'uint64' },
  ],
};

const POLICY = { TO_ORGANIZER: 0, TO_ATTENDEES: 1 } as const;
const STATUS = { NONE: 0n, OPEN: 1n, FINALIZED: 2n, CANCELLED: 3n } as const;
const REASON = { NOT_SELECTED: 0n, ATTENDED: 1n, MISSING_REVEAL: 2n } as const;

const T0 = 1_700_000_000n;
const REVEAL_DEADLINE = T0 + 1_000n;
const EVENT_END = T0 + 5_000n;
const SIG_EXPIRY = T0 + 900n;
const DEPOSIT = parseEther('50');
const BOND = parseEther('500');
const START_BALANCE = parseEther('1000');

const addr = (hex: string) => createAddressFromString(hex);
const ADMIN = addr('0x1111111111111111111111111111111111111111');
const ORGANIZER = addr('0x0000000000000000000000000000000000000a01');
const OPERATOR = addr('0x0000000000000000000000000000000000000a02');
const STRANGER = addr('0x0000000000000000000000000000000000000a03');
const DUST_SINK = addr('0x0000000000000000000000000000000000000a04');
const USERS = Array.from({ length: 6 }, (_, i) =>
  addr('0x00000000000000000000000000000000000000b' + String(i + 1))
);
const ALL_EOAS = [ADMIN, ORGANIZER, OPERATOR, STRANGER, DUST_SINK, ...USERS];

let escrowCompiled: CompiledContract;
let attackerCompiled: CompiledContract;
let iface: Interface;
let attackerIface: Interface;

beforeAll(() => {
  escrowCompiled = compileFairDropEscrow();
  attackerCompiled = compileSolidityContract(
    'EscrowReentrancyAttacker.sol',
    'EscrowReentrancyAttacker',
    path.resolve(process.cwd(), 'contracts/test/fixtures')
  );
  iface = new Interface(escrowCompiled.abi as any);
  attackerIface = new Interface(attackerCompiled.abi as any);
});

/** Returns true when the bytecode contains a PUSH0 (0x5f) opcode, skipping PUSH immediates. */
function containsPush0(bytecodeHex: string): boolean {
  const code = hexToBytes(bytecodeHex as `0x${string}`);
  for (let i = 0; i < code.length; i++) {
    const op = code[i];
    if (op === 0x5f) return true;
    if (op >= 0x60 && op <= 0x7f) i += op - 0x5f; // skip PUSH1..PUSH32 data
    if (op === 0xfe) break; // INVALID marks the start of metadata / data section
  }
  return false;
}

type CallResult = Awaited<ReturnType<Awaited<ReturnType<typeof createEVM>>['runCall']>>;

async function setup() {
  const evm = await createEVM();
  const chainId = Number(evm.common.chainId());
  const attester = Wallet.createRandom();

  for (const a of ALL_EOAS) {
    await evm.stateManager.putAccount(a, createAccount({ nonce: 0n, balance: START_BALANCE }));
  }

  const deploy = await evm.runCall({
    caller: ADMIN,
    data: hexToBytes(escrowCompiled.bytecode as `0x${string}`),
    gasLimit: 10_000_000n,
  });
  expect(deploy.execResult.exceptionError).toBeUndefined();
  const escrow = deploy.createdAddress!;
  const escrowHex = escrow.toString();

  const blockAt = (ts: bigint) =>
    ({
      header: {
        number: 100n,
        timestamp: ts,
        coinbase: ADMIN,
        difficulty: 0n,
        prevRandao: new Uint8Array(32),
        gasLimit: 30_000_000n,
        baseFeePerGas: 1_000_000_000n,
      },
    }) as any;

  const call = (
    caller: Address,
    method: string,
    args: unknown[],
    opts: { value?: bigint; ts?: bigint } = {}
  ) =>
    evm.runCall({
      caller,
      to: escrow,
      value: opts.value ?? 0n,
      data: hexToBytes(iface.encodeFunctionData(method, args) as `0x${string}`),
      gasLimit: 3_000_000n,
      block: blockAt(opts.ts ?? T0),
    });

  const ok = async (p: Promise<CallResult>) => {
    const res = await p;
    if (res.execResult.exceptionError) {
      throw new Error(`expected success, got revert ${errName(res) ?? res.execResult.exceptionError.error}`);
    }
    return res;
  };

  const errName = (res: CallResult): string | undefined => {
    const data = bytesToHex(res.execResult.returnValue);
    if (data === '0x') return undefined;
    try {
      return iface.parseError(data)?.name;
    } catch {
      return undefined;
    }
  };

  const expectRevert = async (p: Promise<CallResult>, name?: string) => {
    const res = await p;
    expect(res.execResult.exceptionError).toBeDefined();
    if (name) expect(errName(res)).toBe(name);
    return res;
  };

  const read = async (method: string, args: unknown[], ts = T0) => {
    const res = await ok(call(STRANGER, method, args, { ts }));
    return iface.decodeFunctionResult(method, bytesToHex(res.execResult.returnValue));
  };

  const balanceOf = async (a: Address) => (await evm.stateManager.getAccount(a))?.balance ?? 0n;

  const domain = { name: 'FairDropEscrow', version: '1', chainId, verifyingContract: escrowHex };
  const sign = (
    eventId: string,
    nullifier: string,
    account: string,
    expiry = SIG_EXPIRY,
    signer: BaseWallet = attester,
    dom: Record<string, unknown> = domain
  ) => signer.signTypedData(dom, REGISTRATION_EIP712_TYPES, { eventId, nullifier, account, expiry });

  const ATTESTER_ROLE = keccak256(toUtf8Bytes('ATTESTER_ROLE'));
  const OPERATOR_ROLE = keccak256(toUtf8Bytes('OPERATOR_ROLE'));
  await ok(call(ADMIN, 'grantRole', [ATTESTER_ROLE, attester.address]));
  await ok(call(ADMIN, 'grantRole', [OPERATOR_ROLE, OPERATOR.toString()]));

  const createEvent = (
    eventId: string,
    policy: number,
    opts: { deposit?: bigint; bond?: bigint; ts?: bigint } = {}
  ) =>
    ok(
      call(ORGANIZER, 'createEvent', [eventId, opts.deposit ?? DEPOSIT, REVEAL_DEADLINE, EVENT_END, policy], {
        value: opts.bond ?? BOND,
        ts: opts.ts ?? T0,
      })
    );

  const register = async (
    eventId: string,
    user: Address,
    nullifier: string,
    opts: { value?: bigint; ts?: bigint } = {}
  ) => {
    const sig = await sign(eventId, nullifier, user.toString());
    return call(user, 'register', [eventId, nullifier, SIG_EXPIRY, sig], {
      value: opts.value ?? DEPOSIT,
      ts: opts.ts ?? T0 + 10n,
    });
  };

  const getEvent = async (eventId: string) => (await read('getEventInfo', [eventId]))[0];
  const getReg = async (eventId: string, n: string) => (await read('getRegistration', [eventId, n]))[0];
  const totalBalances = async (extra: Address[] = []) => {
    let sum = 0n;
    for (const a of [...ALL_EOAS, escrow, ...extra]) sum += await balanceOf(a);
    return sum;
  };

  return {
    evm,
    escrow,
    escrowHex,
    attester,
    domain,
    call,
    ok,
    errName,
    expectRevert,
    read,
    balanceOf,
    sign,
    createEvent,
    register,
    getEvent,
    getReg,
    totalBalances,
    blockAt,
    OPERATOR_ROLE,
    ATTESTER_ROLE,
  };
}

const parseLogs = (res: CallResult) =>
  (res.execResult.logs ?? [])
    .map(([, topics, data]) => {
      try {
        return iface.parseLog({ topics: topics.map((t) => bytesToHex(t)), data: bytesToHex(data) });
      } catch {
        return null;
      }
    })
    .filter((l): l is NonNullable<typeof l> => l !== null);

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('FairDropEscrow v1 (deposit + organizer bond escrow, native MEC)', () => {
  it('compiles for evmVersion paris (no PUSH0) and exposes the spec §8 functions', () => {
    expect(containsPush0(escrowCompiled.deployedBytecode)).toBe(false);
    expect(containsPush0(escrowCompiled.bytecode)).toBe(false);
    for (const fn of [
      'createEvent',
      'register',
      'setWinners',
      'finalizeResults',
      'claimRefund',
      'checkIn',
      'cancelMissingReveal',
      'settleNoShows',
      'claimAttendeeBonus',
      'withdraw',
      'withdrawPlatformDust',
      'getEventInfo',
      'getRegistration',
      'getRegistrationDigest',
    ]) {
      expect(iface.getFunction(fn), fn).not.toBeNull();
    }
    expect(iface.getFunction('createEvent')!.payable).toBe(true);
    expect(iface.getFunction('register')!.payable).toBe(true);
  });

  it('createEvent validates id, schedule and duplicates, and stores the bond and organizer', async () => {
    const h = await setup();
    const eventId = b32('evt_create');
    const ZERO32 = '0x' + '00'.repeat(32);
    await h.expectRevert(
      h.call(ORGANIZER, 'createEvent', [ZERO32, DEPOSIT, REVEAL_DEADLINE, EVENT_END, 0], { ts: T0 }),
      'InvalidEventId'
    );
    // revealDeadline in the past
    await h.expectRevert(
      h.call(ORGANIZER, 'createEvent', [eventId, DEPOSIT, T0 - 1n, EVENT_END, 0], { ts: T0 }),
      'InvalidSchedule'
    );
    // eventEnd before revealDeadline
    await h.expectRevert(
      h.call(ORGANIZER, 'createEvent', [eventId, DEPOSIT, REVEAL_DEADLINE, REVEAL_DEADLINE - 1n, 0], { ts: T0 }),
      'InvalidSchedule'
    );
    // Out-of-range policy enum (raw calldata, last ABI word = 7) is rejected by ABI decoding.
    const goodCalldata = iface.encodeFunctionData('createEvent', [eventId, DEPOSIT, REVEAL_DEADLINE, EVENT_END, 0]);
    const badPolicy = await h.evm.runCall({
      caller: ORGANIZER,
      to: h.escrow,
      data: hexToBytes((goodCalldata.slice(0, -64) + '0'.repeat(63) + '7') as `0x${string}`),
      gasLimit: 3_000_000n,
      block: h.blockAt(T0),
    });
    expect(badPolicy.execResult.exceptionError).toBeDefined();

    const before = await h.balanceOf(ORGANIZER);
    const res = await h.createEvent(b32('evt_create_ok'), POLICY.TO_ATTENDEES);
    expect(await h.balanceOf(ORGANIZER)).toBe(before - BOND);
    expect(await h.balanceOf(h.escrow)).toBe(BOND);
    const created = parseLogs(res).find((l) => l.name === 'EventCreated')!;
    expect(created.args.organizer.toLowerCase()).toBe(ORGANIZER.toString());
    expect(created.args.bond).toBe(BOND);

    const ev = await h.getEvent(b32('evt_create_ok'));
    expect(ev.organizer.toLowerCase()).toBe(ORGANIZER.toString());
    expect(ev.status).toBe(STATUS.OPEN);
    expect(ev.deposit).toBe(DEPOSIT);
    expect(ev.bond).toBe(BOND);
    expect(ev.policy).toBe(BigInt(POLICY.TO_ATTENDEES));

    await h.expectRevert(
      h.call(ORGANIZER, 'createEvent', [b32('evt_create_ok'), DEPOSIT, REVEAL_DEADLINE, EVENT_END, 0], { ts: T0 }),
      'EventAlreadyExists'
    );
  });

  it('happy path (TO_ATTENDEES): register -> winners -> losers claim -> check-in -> settle -> bonus; balances conserve', async () => {
    const h = await setup();
    const eventId = b32('evt_happy');
    const totalStart = await h.totalBalances();
    await h.createEvent(eventId, POLICY.TO_ATTENDEES);

    const nulls = USERS.map((_, i) => b32(`happy_null_${i}`));
    for (let i = 0; i < 5; i++) {
      const res = await h.ok(h.register(eventId, USERS[i], nulls[i]));
      const log = parseLogs(res).find((l) => l.name === 'Registered')!;
      expect(log.args.nullifier).toBe(nulls[i]);
      expect(log.args.attester).toBe(h.attester.address);
    }
    expect(await h.balanceOf(h.escrow)).toBe(BOND + 5n * DEPOSIT);
    expect((await h.getEvent(eventId)).registeredCount).toBe(5n);

    // Winners in two batches (organizer, then operator); the duplicate is skipped.
    await h.ok(h.call(ORGANIZER, 'setWinners', [eventId, [nulls[0], nulls[1]]], { ts: T0 + 100n }));
    const batch2 = await h.ok(
      h.call(OPERATOR, 'setWinners', [eventId, [nulls[1], nulls[2]]], { ts: T0 + 101n })
    );
    expect(parseLogs(batch2).filter((l) => l.name === 'WinnerSelected')).toHaveLength(1);
    expect((await h.getEvent(eventId)).winnerCount).toBe(3n);

    // Losers cannot claim before results are final.
    await h.expectRevert(h.call(USERS[3], 'claimRefund', [eventId, nulls[3]], { ts: T0 + 102n }), 'WrongStatus');

    const fin = await h.ok(h.call(ORGANIZER, 'finalizeResults', [eventId], { ts: REVEAL_DEADLINE }));
    expect(parseLogs(fin).map((l) => l.name)).toEqual(['ResultsFinalized', 'BondReturned']);
    expect(await h.read('pendingWithdrawals', [ORGANIZER.toString()])).toEqual([BOND]);
    expect((await h.getEvent(eventId)).status).toBe(STATUS.FINALIZED);

    // Organizer pulls the bond.
    const orgBefore = await h.balanceOf(ORGANIZER);
    await h.ok(h.call(ORGANIZER, 'withdraw', [], { ts: REVEAL_DEADLINE + 1n }));
    expect(await h.balanceOf(ORGANIZER)).toBe(orgBefore + BOND);

    // Losers claim (one claimed by a stranger on their behalf: funds still go to the account).
    const u3Before = await h.balanceOf(USERS[3]);
    const refund = await h.ok(h.call(USERS[3], 'claimRefund', [eventId, nulls[3]], { ts: T0 + 2_000n }));
    const refundLog = parseLogs(refund).find((l) => l.name === 'DepositRefunded')!;
    expect(refundLog.args.reason).toBe(REASON.NOT_SELECTED);
    expect(await h.balanceOf(USERS[3])).toBe(u3Before + DEPOSIT);
    const u4Before = await h.balanceOf(USERS[4]);
    const strangerBefore = await h.balanceOf(STRANGER);
    await h.ok(h.call(STRANGER, 'claimRefund', [eventId, nulls[4]], { ts: T0 + 2_000n }));
    expect(await h.balanceOf(USERS[4])).toBe(u4Before + DEPOSIT);
    expect(await h.balanceOf(STRANGER)).toBe(strangerBefore);

    // Winners 0 and 1 check in; winner 2 is a no-show.
    for (const i of [0, 1]) {
      const res = await h.ok(h.call(OPERATOR, 'checkIn', [eventId, nulls[i]], { ts: T0 + 3_000n }));
      expect(parseLogs(res).map((l) => l.name)).toEqual(['CheckedIn', 'DepositRefunded']);
      const before = await h.balanceOf(USERS[i]);
      await h.ok(h.call(USERS[i], 'withdraw', [], { ts: T0 + 3_001n }));
      expect(await h.balanceOf(USERS[i])).toBe(before + DEPOSIT);
    }

    // Bonus not claimable before settlement.
    await h.expectRevert(h.call(USERS[0], 'claimAttendeeBonus', [eventId, nulls[0]], { ts: T0 + 3_002n }), 'NotEligible');

    const settle = await h.ok(h.call(STRANGER, 'settleNoShows', [eventId], { ts: EVENT_END + 1n }));
    const settled = parseLogs(settle).find((l) => l.name === 'NoShowsSettled')!;
    expect(settled.args.noShowCount).toBe(1n);
    expect(settled.args.forfeitedTotal).toBe(DEPOSIT);
    expect(settled.args.perAttendeeBonus).toBe(DEPOSIT / 2n);
    expect(settled.args.dust).toBe(0n);

    // No-show winner can never claim.
    await h.expectRevert(h.call(USERS[2], 'claimRefund', [eventId, nulls[2]], { ts: EVENT_END + 2n }), 'NotEligible');
    await h.expectRevert(h.call(USERS[2], 'claimAttendeeBonus', [eventId, nulls[2]], { ts: EVENT_END + 2n }), 'NotEligible');
    // A loser is not an attendee.
    await h.expectRevert(h.call(USERS[3], 'claimAttendeeBonus', [eventId, nulls[3]], { ts: EVENT_END + 2n }), 'NotEligible');

    for (const i of [0, 1]) {
      const before = await h.balanceOf(USERS[i]);
      await h.ok(h.call(USERS[i], 'claimAttendeeBonus', [eventId, nulls[i]], { ts: EVENT_END + 2n }));
      expect(await h.balanceOf(USERS[i])).toBe(before + DEPOSIT / 2n);
      await h.expectRevert(
        h.call(USERS[i], 'claimAttendeeBonus', [eventId, nulls[i]], { ts: EVENT_END + 3n }),
        'AlreadyClaimed'
      );
    }

    // Conservation: everything paid out, escrow empty, total supply unchanged.
    expect(await h.balanceOf(h.escrow)).toBe(0n);
    expect(await h.read('platformDust', [])).toEqual([0n]);
    expect(await h.totalBalances()).toBe(totalStart);
    // Net effect per role: attendees +25, no-show -50, losers 0, organizer 0.
    expect(await h.balanceOf(USERS[0])).toBe(START_BALANCE + DEPOSIT / 2n);
    expect(await h.balanceOf(USERS[2])).toBe(START_BALANCE - DEPOSIT);
    expect(await h.balanceOf(USERS[3])).toBe(START_BALANCE);
    expect(await h.balanceOf(ORGANIZER)).toBe(START_BALANCE);

    // Registration state reflects settlement.
    const r0 = await h.getReg(eventId, nulls[0]);
    expect(r0.account.toLowerCase()).toBe(USERS[0].toString());
    expect([r0.registered, r0.winner, r0.attended, r0.depositSettled, r0.bonusClaimed]).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  it('TO_ORGANIZER policy credits the no-show pool to the organizer; bonus is not claimable', async () => {
    const h = await setup();
    const eventId = b32('evt_to_org');
    const totalStart = await h.totalBalances();
    await h.createEvent(eventId, POLICY.TO_ORGANIZER);
    const nulls = [0, 1, 2, 3].map((i) => b32(`org_null_${i}`));
    for (let i = 0; i < 4; i++) await h.ok(h.register(eventId, USERS[i], nulls[i]));
    await h.ok(h.call(OPERATOR, 'setWinners', [eventId, [nulls[0], nulls[1], nulls[2]]], { ts: T0 + 100n }));
    await h.ok(h.call(OPERATOR, 'finalizeResults', [eventId], { ts: T0 + 200n }));
    await h.ok(h.call(USERS[3], 'claimRefund', [eventId, nulls[3]], { ts: T0 + 300n }));
    await h.ok(h.call(OPERATOR, 'checkIn', [eventId, nulls[0]], { ts: T0 + 4_000n }));
    await h.ok(h.call(USERS[0], 'withdraw', [], { ts: T0 + 4_001n }));

    const settle = await h.ok(h.call(STRANGER, 'settleNoShows', [eventId], { ts: EVENT_END + 1n }));
    const settled = parseLogs(settle).find((l) => l.name === 'NoShowsSettled')!;
    expect(settled.args.policy).toBe(BigInt(POLICY.TO_ORGANIZER));
    expect(settled.args.noShowCount).toBe(2n);
    expect(settled.args.organizerCredited.toLowerCase()).toBe(ORGANIZER.toString());
    expect(await h.read('pendingWithdrawals', [ORGANIZER.toString()])).toEqual([BOND + 2n * DEPOSIT]);

    await h.expectRevert(
      h.call(USERS[0], 'claimAttendeeBonus', [eventId, nulls[0]], { ts: EVENT_END + 2n }),
      'NotEligible'
    );

    await h.ok(h.call(ORGANIZER, 'withdraw', [], { ts: EVENT_END + 2n }));
    await h.expectRevert(h.call(ORGANIZER, 'withdraw', [], { ts: EVENT_END + 3n }), 'NothingToWithdraw');
    expect(await h.balanceOf(ORGANIZER)).toBe(START_BALANCE + 2n * DEPOSIT);
    expect(await h.balanceOf(h.escrow)).toBe(0n);
    expect(await h.totalBalances()).toBe(totalStart);
  });

  it('TO_ATTENDEES: uneven split leaves dust for the platform; zero attendees falls back to the organizer', async () => {
    const h = await setup();
    const totalStart = await h.totalBalances();
    const deposit = 10n; // wei, to force a remainder
    const eventId = b32('evt_dust');
    await h.createEvent(eventId, POLICY.TO_ATTENDEES, { deposit, bond: 0n });
    const nulls = [0, 1, 2, 3, 4].map((i) => b32(`dust_null_${i}`));
    for (let i = 0; i < 5; i++) await h.ok(h.register(eventId, USERS[i], nulls[i], { value: deposit }));
    await h.ok(h.call(ORGANIZER, 'setWinners', [eventId, nulls], { ts: T0 + 100n }));
    await h.ok(h.call(ORGANIZER, 'finalizeResults', [eventId], { ts: T0 + 101n }));
    for (const i of [0, 1, 2]) await h.ok(h.call(OPERATOR, 'checkIn', [eventId, nulls[i]], { ts: T0 + 2_000n }));

    const settle = await h.ok(h.call(STRANGER, 'settleNoShows', [eventId], { ts: EVENT_END + 1n }));
    const settled = parseLogs(settle).find((l) => l.name === 'NoShowsSettled')!;
    // 2 no-shows * 10 wei = 20 wei, 3 attendees -> 6 each, 2 wei dust.
    expect(settled.args.forfeitedTotal).toBe(20n);
    expect(settled.args.perAttendeeBonus).toBe(6n);
    expect(settled.args.dust).toBe(2n);
    expect(await h.read('platformDust', [])).toEqual([2n]);

    for (const i of [0, 1, 2]) {
      await h.ok(h.call(USERS[i], 'withdraw', [], { ts: EVENT_END + 2n }));
      await h.ok(h.call(USERS[i], 'claimAttendeeBonus', [eventId, nulls[i]], { ts: EVENT_END + 2n }));
    }
    expect(await h.balanceOf(h.escrow)).toBe(2n);
    await h.expectRevert(h.call(STRANGER, 'withdrawPlatformDust', [DUST_SINK.toString()], { ts: EVENT_END + 3n }));
    await h.ok(h.call(ADMIN, 'withdrawPlatformDust', [DUST_SINK.toString()], { ts: EVENT_END + 3n }));
    expect(await h.balanceOf(DUST_SINK)).toBe(START_BALANCE + 2n);
    expect(await h.balanceOf(h.escrow)).toBe(0n);
    expect(await h.totalBalances()).toBe(totalStart);

    // Zero attendees under TO_ATTENDEES: pool goes to the organizer (spec §4).
    const evt2 = b32('evt_nobody_came');
    await h.createEvent(evt2, POLICY.TO_ATTENDEES, { bond: 0n });
    await h.ok(h.register(evt2, USERS[0], b32('nobody_0')));
    await h.ok(h.register(evt2, USERS[1], b32('nobody_1')));
    await h.ok(h.call(ORGANIZER, 'setWinners', [evt2, [b32('nobody_0'), b32('nobody_1')]], { ts: T0 + 100n }));
    await h.ok(h.call(ORGANIZER, 'finalizeResults', [evt2], { ts: T0 + 101n }));
    const s2 = await h.ok(h.call(STRANGER, 'settleNoShows', [evt2], { ts: EVENT_END + 1n }));
    const l2 = parseLogs(s2).find((l) => l.name === 'NoShowsSettled')!;
    expect(l2.args.organizerCredited.toLowerCase()).toBe(ORGANIZER.toString());
    expect(await h.read('pendingWithdrawals', [ORGANIZER.toString()])).toEqual([2n * DEPOSIT]);
  });

  it('rejects a second registration by the same nullifier, even from another account with a valid signature', async () => {
    const h = await setup();
    const eventId = b32('evt_dup');
    await h.createEvent(eventId, POLICY.TO_ATTENDEES);
    const n = b32('dup_null');
    await h.ok(h.register(eventId, USERS[0], n));
    await h.expectRevert(h.register(eventId, USERS[0], n), 'NullifierAlreadyRegistered');
    await h.expectRevert(h.register(eventId, USERS[1], n), 'NullifierAlreadyRegistered');
    // Same nullifier is independent per event.
    const other = b32('evt_dup_other');
    await h.createEvent(other, POLICY.TO_ATTENDEES);
    await h.ok(h.register(other, USERS[0], n));
    expect((await h.getEvent(eventId)).registeredCount).toBe(1n);
    expect(await h.balanceOf(h.escrow)).toBe(2n * BOND + 2n * DEPOSIT);
  });

  it('rejects bad, foreign, mis-bound and expired attester signatures', async () => {
    const h = await setup();
    const eventId = b32('evt_sig');
    await h.createEvent(eventId, POLICY.TO_ATTENDEES);
    const n = b32('sig_null');
    const user = USERS[0];
    const reg = (sig: string, opts: { expiry?: bigint; ts?: bigint; caller?: Address } = {}) =>
      h.call(opts.caller ?? user, 'register', [eventId, n, opts.expiry ?? SIG_EXPIRY, sig], {
        value: DEPOSIT,
        ts: opts.ts ?? T0 + 10n,
      });

    // Signed by a key without ATTESTER_ROLE.
    const rogue = Wallet.createRandom();
    await h.expectRevert(reg(await h.sign(eventId, n, user.toString(), SIG_EXPIRY, rogue)), 'UnauthorizedAttester');
    // Signed for another account (front-running a leaked signature).
    const forUser1 = await h.sign(eventId, n, USERS[1].toString());
    await h.expectRevert(reg(forUser1), 'UnauthorizedAttester');
    // Wrong chainId / verifying contract / domain name.
    await h.expectRevert(
      reg(await h.sign(eventId, n, user.toString(), SIG_EXPIRY, h.attester, { ...h.domain, chainId: h.domain.chainId + 1 })),
      'UnauthorizedAttester'
    );
    await h.expectRevert(
      reg(
        await h.sign(eventId, n, user.toString(), SIG_EXPIRY, h.attester, {
          ...h.domain,
          verifyingContract: '0x9999999999999999999999999999999999999999',
        })
      ),
      'UnauthorizedAttester'
    );
    await h.expectRevert(
      reg(await h.sign(eventId, n, user.toString(), SIG_EXPIRY, h.attester, { ...h.domain, name: 'FairDropProofRegistry' })),
      'UnauthorizedAttester'
    );
    // Tampered expiry (signature was for SIG_EXPIRY).
    const valid = await h.sign(eventId, n, user.toString());
    await h.expectRevert(reg(valid, { expiry: SIG_EXPIRY + 1n }), 'UnauthorizedAttester');
    // Malformed signature bytes.
    await h.expectRevert(reg('0x1234'));
    // Expired.
    await h.expectRevert(reg(valid, { ts: SIG_EXPIRY + 1n }), 'SignatureExpired');
    // Revoked attester.
    await h.ok(h.call(ADMIN, 'revokeRole', [h.ATTESTER_ROLE, h.attester.address]));
    await h.expectRevert(reg(valid), 'UnauthorizedAttester');
    await h.ok(h.call(ADMIN, 'grantRole', [h.ATTESTER_ROLE, h.attester.address]));

    // The digest helper matches ethers' EIP-712 hashing, and the valid signature works at the expiry instant.
    const [digest] = await h.read('getRegistrationDigest', [eventId, n, user.toString(), SIG_EXPIRY]);
    const { TypedDataEncoder } = await import('ethers');
    expect(digest).toBe(
      TypedDataEncoder.hash(h.domain, REGISTRATION_EIP712_TYPES, {
        eventId,
        nullifier: n,
        account: user.toString(),
        expiry: SIG_EXPIRY,
      })
    );
    await h.ok(reg(valid, { ts: SIG_EXPIRY }));
    expect(await h.balanceOf(h.escrow)).toBe(BOND + DEPOSIT);
  });

  it('rejects wrong deposit amounts, unknown events, zero nullifier and late registration', async () => {
    const h = await setup();
    const eventId = b32('evt_amount');
    await h.createEvent(eventId, POLICY.TO_ATTENDEES);
    await h.expectRevert(h.register(eventId, USERS[0], b32('a0'), { value: DEPOSIT - 1n }), 'WrongDepositAmount');
    await h.expectRevert(h.register(eventId, USERS[0], b32('a0'), { value: DEPOSIT + 1n }), 'WrongDepositAmount');
    await h.expectRevert(h.register(eventId, USERS[0], b32('a0'), { value: 0n }), 'WrongDepositAmount');
    await h.expectRevert(h.register(b32('no_such_event'), USERS[0], b32('a0')), 'EventNotFound');
    await h.expectRevert(
      h.register(eventId, USERS[0], '0x' + '00'.repeat(32)),
      'InvalidNullifier'
    );
    // After revealDeadline registration is closed (signature expiry pushed out to isolate the check).
    const lateSig = await h.sign(eventId, b32('a1'), USERS[1].toString(), REVEAL_DEADLINE + 100n);
    await h.expectRevert(
      h.call(USERS[1], 'register', [eventId, b32('a1'), REVEAL_DEADLINE + 100n, lateSig], {
        value: DEPOSIT,
        ts: REVEAL_DEADLINE + 1n,
      }),
      'RegistrationClosed'
    );
    expect(await h.balanceOf(h.escrow)).toBe(BOND);

    // Deposit-free event: msg.value must be exactly 0.
    const free = b32('evt_free');
    await h.createEvent(free, POLICY.TO_ATTENDEES, { deposit: 0n, bond: 0n });
    await h.expectRevert(h.register(free, USERS[0], b32('f0'), { value: 1n }), 'WrongDepositAmount');
    await h.ok(h.register(free, USERS[0], b32('f0'), { value: 0n }));

    // Registration closes once results are final.
    await h.ok(h.register(eventId, USERS[0], b32('a0')));
    await h.ok(h.call(ORGANIZER, 'finalizeResults', [eventId], { ts: T0 + 20n }));
    await h.expectRevert(h.register(eventId, USERS[2], b32('a2'), { ts: T0 + 21n }), 'RegistrationClosed');
  });

  it('enforces setWinners/finalizeResults authorization and revealDeadline', async () => {
    const h = await setup();
    const eventId = b32('evt_winners');
    await h.createEvent(eventId, POLICY.TO_ATTENDEES);
    const n0 = b32('w0');
    await h.ok(h.register(eventId, USERS[0], n0));

    await h.expectRevert(h.call(STRANGER, 'setWinners', [eventId, [n0]], { ts: T0 + 100n }), 'Unauthorized');
    await h.expectRevert(h.call(USERS[0], 'finalizeResults', [eventId], { ts: T0 + 100n }), 'Unauthorized');
    await h.expectRevert(h.call(ORGANIZER, 'setWinners', [eventId, [b32('ghost')]], { ts: T0 + 100n }), 'NotRegistered');
    await h.expectRevert(
      h.call(ORGANIZER, 'setWinners', [eventId, [n0]], { ts: REVEAL_DEADLINE + 1n }),
      'RevealDeadlinePassed'
    );
    await h.expectRevert(
      h.call(OPERATOR, 'setWinners', [eventId, [n0]], { ts: REVEAL_DEADLINE + 1n }),
      'RevealDeadlinePassed'
    );
    await h.expectRevert(
      h.call(ORGANIZER, 'finalizeResults', [eventId], { ts: REVEAL_DEADLINE + 1n }),
      'RevealDeadlinePassed'
    );
    // Exactly at the deadline is still allowed.
    await h.ok(h.call(ORGANIZER, 'setWinners', [eventId, [n0]], { ts: REVEAL_DEADLINE }));
    await h.ok(h.call(ORGANIZER, 'finalizeResults', [eventId], { ts: REVEAL_DEADLINE }));
    await h.expectRevert(h.call(ORGANIZER, 'finalizeResults', [eventId], { ts: REVEAL_DEADLINE }), 'WrongStatus');
    await h.expectRevert(h.call(ORGANIZER, 'setWinners', [eventId, [n0]], { ts: REVEAL_DEADLINE }), 'WrongStatus');
    // Finalized events cannot be cancelled.
    await h.expectRevert(h.call(STRANGER, 'cancelMissingReveal', [eventId], { ts: REVEAL_DEADLINE + 10n }), 'WrongStatus');
  });

  it('cancelMissingReveal: rejected before/at deadline; afterwards everyone gets deposit + equal bond share, dust to platform', async () => {
    const h = await setup();
    const totalStart = await h.totalBalances();
    const eventId = b32('evt_cancel');
    await h.createEvent(eventId, POLICY.TO_ATTENDEES);
    const nulls = [0, 1, 2].map((i) => b32(`cancel_null_${i}`));
    for (let i = 0; i < 3; i++) await h.ok(h.register(eventId, USERS[i], nulls[i]));
    // Partial winner list does not protect a non-finalized event.
    await h.ok(h.call(ORGANIZER, 'setWinners', [eventId, [nulls[0]]], { ts: T0 + 100n }));

    await h.expectRevert(h.call(STRANGER, 'cancelMissingReveal', [eventId], { ts: T0 + 500n }), 'RevealNotOverdue');
    await h.expectRevert(h.call(STRANGER, 'cancelMissingReveal', [eventId], { ts: REVEAL_DEADLINE }), 'RevealNotOverdue');
    await h.expectRevert(h.call(STRANGER, 'cancelMissingReveal', [b32('nope')], { ts: REVEAL_DEADLINE + 1n }), 'EventNotFound');

    const cancel = await h.ok(h.call(STRANGER, 'cancelMissingReveal', [eventId], { ts: REVEAL_DEADLINE + 1n }));
    const log = parseLogs(cancel).find((l) => l.name === 'EventCancelled')!;
    const share = BOND / 3n;
    const dust = BOND - share * 3n;
    expect(dust).toBe(2n); // 500e18 / 3 leaves 2 wei
    expect(log.args.sharePerRegistrant).toBe(share);
    expect(log.args.dust).toBe(dust);
    expect((await h.getEvent(eventId)).status).toBe(STATUS.CANCELLED);

    // No transitions after cancellation.
    await h.expectRevert(h.call(STRANGER, 'cancelMissingReveal', [eventId], { ts: REVEAL_DEADLINE + 2n }), 'WrongStatus');
    await h.expectRevert(h.call(ORGANIZER, 'finalizeResults', [eventId], { ts: REVEAL_DEADLINE + 2n }), 'WrongStatus');
    await h.expectRevert(h.call(OPERATOR, 'checkIn', [eventId, nulls[0]], { ts: REVEAL_DEADLINE + 2n }), 'WrongStatus');
    await h.expectRevert(h.call(STRANGER, 'settleNoShows', [eventId], { ts: EVENT_END + 1n }), 'WrongStatus');

    for (let i = 0; i < 3; i++) {
      const before = await h.balanceOf(USERS[i]);
      const res = await h.ok(h.call(USERS[i], 'claimRefund', [eventId, nulls[i]], { ts: REVEAL_DEADLINE + 3n }));
      const r = parseLogs(res).find((l) => l.name === 'DepositRefunded')!;
      expect(r.args.reason).toBe(REASON.MISSING_REVEAL);
      expect(r.args.bonus).toBe(share);
      expect(await h.balanceOf(USERS[i])).toBe(before + DEPOSIT + share);
      await h.expectRevert(
        h.call(USERS[i], 'claimRefund', [eventId, nulls[i]], { ts: REVEAL_DEADLINE + 4n }),
        'AlreadyClaimed'
      );
    }

    // Organizer lost the bond; dust sits in the contract until the admin withdraws it.
    expect(await h.balanceOf(ORGANIZER)).toBe(START_BALANCE - BOND);
    expect(await h.read('pendingWithdrawals', [ORGANIZER.toString()])).toEqual([0n]);
    expect(await h.balanceOf(h.escrow)).toBe(dust);
    expect(await h.read('platformDust', [])).toEqual([dust]);
    await h.ok(h.call(ADMIN, 'withdrawPlatformDust', [DUST_SINK.toString()], { ts: REVEAL_DEADLINE + 5n }));
    expect(await h.balanceOf(h.escrow)).toBe(0n);
    // Conservation: total in (bond + deposits) == total out (refunds + shares) + dust.
    expect(3n * (DEPOSIT + share) + dust).toBe(BOND + 3n * DEPOSIT);
    expect(await h.totalBalances()).toBe(totalStart);
  });

  it('cancelMissingReveal with zero registrants sends the whole slashed bond to platform dust', async () => {
    const h = await setup();
    const eventId = b32('evt_cancel_empty');
    await h.createEvent(eventId, POLICY.TO_ORGANIZER);
    const res = await h.ok(h.call(STRANGER, 'cancelMissingReveal', [eventId], { ts: REVEAL_DEADLINE + 1n }));
    const log = parseLogs(res).find((l) => l.name === 'EventCancelled')!;
    expect(log.args.sharePerRegistrant).toBe(0n);
    expect(log.args.dust).toBe(BOND);
    expect(await h.read('platformDust', [])).toEqual([BOND]);
  });

  it('makes double refunds impossible (claim twice, check-in twice, claim after check-in, withdraw twice)', async () => {
    const h = await setup();
    const eventId = b32('evt_double');
    await h.createEvent(eventId, POLICY.TO_ORGANIZER);
    const win = b32('double_win');
    const lose = b32('double_lose');
    await h.ok(h.register(eventId, USERS[0], win));
    await h.ok(h.register(eventId, USERS[1], lose));

    // Check-in is impossible before results.
    await h.expectRevert(h.call(OPERATOR, 'checkIn', [eventId, win], { ts: T0 + 50n }), 'WrongStatus');
    await h.ok(h.call(ORGANIZER, 'setWinners', [eventId, [win]], { ts: T0 + 100n }));
    await h.ok(h.call(ORGANIZER, 'finalizeResults', [eventId], { ts: T0 + 101n }));

    // Loser: claim once only; cannot be checked in.
    await h.ok(h.call(USERS[1], 'claimRefund', [eventId, lose], { ts: T0 + 200n }));
    await h.expectRevert(h.call(USERS[1], 'claimRefund', [eventId, lose], { ts: T0 + 201n }), 'AlreadyClaimed');
    await h.expectRevert(h.call(OPERATOR, 'checkIn', [eventId, lose], { ts: T0 + 201n }), 'NotEligible');

    // Winner: claimRefund never works; check-in refunds exactly once.
    await h.expectRevert(h.call(USERS[0], 'claimRefund', [eventId, win], { ts: T0 + 300n }), 'NotEligible');
    await h.expectRevert(h.call(ORGANIZER, 'checkIn', [eventId, win], { ts: T0 + 300n })); // not OPERATOR
    await h.expectRevert(h.call(STRANGER, 'checkIn', [eventId, win], { ts: T0 + 300n }));
    await h.ok(h.call(OPERATOR, 'checkIn', [eventId, win], { ts: T0 + 300n }));
    await h.expectRevert(h.call(OPERATOR, 'checkIn', [eventId, win], { ts: T0 + 301n }), 'AlreadyCheckedIn');
    await h.expectRevert(h.call(USERS[0], 'claimRefund', [eventId, win], { ts: T0 + 302n }), 'AlreadyClaimed');
    expect(await h.read('pendingWithdrawals', [USERS[0].toString()])).toEqual([DEPOSIT]);
    await h.ok(h.call(USERS[0], 'withdraw', [], { ts: T0 + 303n }));
    await h.expectRevert(h.call(USERS[0], 'withdraw', [], { ts: T0 + 304n }), 'NothingToWithdraw');
    expect(await h.balanceOf(USERS[0])).toBe(START_BALANCE);
    expect(await h.balanceOf(USERS[1])).toBe(START_BALANCE);
    await h.expectRevert(h.call(USERS[2], 'claimRefund', [eventId, b32('never_registered')], { ts: T0 + 305n }), 'NotRegistered');
  });

  it('settleNoShows: rejected before/at eventEnd and when run twice; check-in closes after settlement', async () => {
    const h = await setup();
    const eventId = b32('evt_settle');
    await h.createEvent(eventId, POLICY.TO_ATTENDEES);
    const nulls = [0, 1].map((i) => b32(`settle_${i}`));
    for (let i = 0; i < 2; i++) await h.ok(h.register(eventId, USERS[i], nulls[i]));

    await h.expectRevert(h.call(STRANGER, 'settleNoShows', [eventId], { ts: EVENT_END + 1n }), 'WrongStatus'); // not finalized
    await h.ok(h.call(ORGANIZER, 'setWinners', [eventId, nulls], { ts: T0 + 100n }));
    await h.ok(h.call(ORGANIZER, 'finalizeResults', [eventId], { ts: T0 + 101n }));
    await h.ok(h.call(OPERATOR, 'checkIn', [eventId, nulls[0]], { ts: T0 + 2_000n }));

    await h.expectRevert(h.call(STRANGER, 'settleNoShows', [eventId], { ts: T0 + 2_001n }), 'EventNotEnded');
    await h.expectRevert(h.call(STRANGER, 'settleNoShows', [eventId], { ts: EVENT_END }), 'EventNotEnded');
    // Late check-in sync is still accepted after eventEnd but before settlement.
    await h.ok(h.call(OPERATOR, 'checkIn', [eventId, nulls[1]], { ts: EVENT_END }));
    await h.ok(h.call(STRANGER, 'settleNoShows', [eventId], { ts: EVENT_END + 1n }));
    await h.expectRevert(h.call(STRANGER, 'settleNoShows', [eventId], { ts: EVENT_END + 2n }), 'AlreadySettled');
    await h.expectRevert(h.call(OPERATOR, 'checkIn', [eventId, nulls[1]], { ts: EVENT_END + 2n }), 'AlreadySettled');

    const ev = await h.getEvent(eventId);
    expect(ev.noShowsSettled).toBe(true);
    expect(ev.attendedCount).toBe(2n);
    expect(ev.attendeeBonus).toBe(0n);
  });

  it('blocks reentrancy from a malicious receiver on claimRefund and withdraw', async () => {
    const h = await setup();
    const deployAttacker = async () => {
      const data = attackerCompiled.bytecode + attackerIface.encodeDeploy([h.escrowHex]).slice(2);
      const res = await h.evm.runCall({
        caller: STRANGER,
        data: hexToBytes(data as `0x${string}`),
        gasLimit: 3_000_000n,
      });
      expect(res.execResult.exceptionError).toBeUndefined();
      return res.createdAddress!;
    };
    const attackerCall = (attacker: Address, method: string, args: unknown[], value = 0n, ts = T0 + 10n) =>
      h.evm.runCall({
        caller: STRANGER,
        to: attacker,
        value,
        data: hexToBytes(attackerIface.encodeFunctionData(method, args) as `0x${string}`),
        gasLimit: 3_000_000n,
        block: h.blockAt(ts),
      });
    const attackerRead = async (attacker: Address, method: string) => {
      const res = await attackerCall(attacker, method, []);
      return attackerIface.decodeFunctionResult(method, bytesToHex(res.execResult.returnValue))[0];
    };

    const eventId = b32('evt_reentrancy');
    await h.createEvent(eventId, POLICY.TO_ATTENDEES);

    // Attacker A: loser who re-enters claimRefund from receive().
    const a = await deployAttacker();
    const nA = b32('attacker_a');
    const sigA = await h.sign(eventId, nA, a.toString());
    await h.ok(
      attackerCall(a, 'exec', [iface.encodeFunctionData('register', [eventId, nA, SIG_EXPIRY, sigA])], DEPOSIT)
    );
    // Attacker B: winner who re-enters withdraw() after check-in.
    const b = await deployAttacker();
    const nB = b32('attacker_b');
    const sigB = await h.sign(eventId, nB, b.toString());
    await h.ok(
      attackerCall(b, 'exec', [iface.encodeFunctionData('register', [eventId, nB, SIG_EXPIRY, sigB])], DEPOSIT)
    );
    // An honest loser whose funds must stay safe.
    const nH = b32('honest');
    await h.ok(h.register(eventId, USERS[0], nH));

    await h.ok(h.call(ORGANIZER, 'setWinners', [eventId, [nB]], { ts: T0 + 100n }));
    await h.ok(h.call(ORGANIZER, 'finalizeResults', [eventId], { ts: T0 + 101n }));
    await h.ok(h.call(ORGANIZER, 'withdraw', [], { ts: T0 + 102n }));
    expect(await h.balanceOf(h.escrow)).toBe(3n * DEPOSIT);

    const claimData = iface.encodeFunctionData('claimRefund', [eventId, nA]);
    await h.ok(attackerCall(a, 'setReentryData', [claimData]));
    await h.ok(attackerCall(a, 'exec', [claimData], 0n, T0 + 200n));
    expect(await attackerRead(a, 'reentryAttempts')).toBe(1n);
    expect(await attackerRead(a, 'reentrySucceeded')).toBe(false);
    expect(await h.balanceOf(a)).toBe(DEPOSIT);
    expect(await h.balanceOf(h.escrow)).toBe(2n * DEPOSIT);
    // A later direct replay is also rejected.
    const replay = await attackerCall(a, 'exec', [claimData], 0n, T0 + 201n);
    expect(replay.execResult.exceptionError).toBeDefined();
    expect(h.errName(replay)).toBe('AlreadyClaimed');

    await h.ok(h.call(OPERATOR, 'checkIn', [eventId, nB], { ts: T0 + 300n }));
    const withdrawData = iface.encodeFunctionData('withdraw', []);
    await h.ok(attackerCall(b, 'setReentryData', [withdrawData]));
    await h.ok(attackerCall(b, 'exec', [withdrawData], 0n, T0 + 301n));
    expect(await attackerRead(b, 'reentrySucceeded')).toBe(false);
    expect(await h.balanceOf(b)).toBe(DEPOSIT);
    expect(await h.balanceOf(h.escrow)).toBe(DEPOSIT);

    // The honest loser can still be refunded in full.
    await h.ok(h.call(USERS[0], 'claimRefund', [eventId, nH], { ts: T0 + 400n }));
    expect(await h.balanceOf(h.escrow)).toBe(0n);
    expect(await h.balanceOf(USERS[0])).toBe(START_BALANCE);
  });
});
