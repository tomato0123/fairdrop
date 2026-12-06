import crypto from 'node:crypto';
import type {
  DepositRecord,
  DepositSettings,
  DepositSettleReason,
  DepositSource,
  EventDepositSummary,
  MissingRevealCancelResult,
  NoShowPolicy,
  NoShowSettlementResult,
  OrganizerBondRecord,
} from '@fairdrop/shared';
import { formatMec, parseMec, splitMec } from './mec-amount.js';

/**
 * Participant deposits, organizer bonds and their settlement (docs/SPEC_DEPOSIT_BOND.md §2-§4).
 *
 * The ledger is an in-memory demo ledger: every user starts with DEMO_STARTING_BALANCE_MEC of simulated
 * MEC; locking debits it, refunds and bonuses credit it. All state changes are synchronous, so each
 * operation is atomic with respect to other requests (Node runs them on one thread), and settlement
 * is idempotent: a deposit leaves LOCKED exactly once, batch settlements store and replay their result.
 *
 * On-chain mirroring (FairDropEscrow) is a pluggable hook: `chainMirror.mirror()` is called after every
 * movement; when it resolves with a tx hash the hash is recorded on the affected record. Mirror failures
 * never roll back the ledger (the ledger is the source of truth for the demo).
 */

export const DEMO_STARTING_BALANCE_MEC = '1000';

export type DepositMovement =
  | { kind: 'DEPOSIT_LOCKED' | 'DEPOSIT_REFUNDED' | 'DEPOSIT_FORFEITED' | 'DEPOSIT_BONUS'; deposit: DepositRecord }
  | { kind: 'BOND_LOCKED' | 'BOND_RETURNED' | 'BOND_SLASHED'; bond: OrganizerBondRecord }
  | { kind: 'NO_SHOWS_SETTLED'; result: NoShowSettlementResult }
  | { kind: 'MISSING_REVEAL_CANCELLED'; result: MissingRevealCancelResult };

export interface DepositChainMirror {
  mirror(movement: DepositMovement): Promise<{ chainTxHash?: string } | void>;
}

/** Default: nothing is mirrored on-chain. */
export const NOOP_CHAIN_MIRROR: DepositChainMirror = {
  mirror: async () => undefined,
};

export class DepositServiceError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export interface DepositServiceOptions {
  startingBalanceMec?: string;
  chainMirror?: DepositChainMirror;
  /** False once a real escrow mirror moves real MEC. */
  isDemoMoney?: boolean;
  now?: () => Date;
  onMirrorError?: (err: unknown, movement: DepositMovement) => void;
}

/** How a LOCKED deposit is settled when the event's no-show settlement runs. */
export type NoShowClassification = 'NO_SHOW' | Exclude<DepositSettleReason, 'NO_SHOW' | 'ATTENDED'>;

const key = (eventId: string, participantKey: string) => `${eventId}|${participantKey}`;

export class DepositService {
  private readonly startingBalance: bigint;
  private readonly chainMirror: DepositChainMirror;
  private readonly now: () => Date;
  readonly isDemoMoney: boolean;

  private balances = new Map<string, bigint>();
  private deposits = new Map<string, DepositRecord>();
  /** One LOCKED deposit per (event, participantKey). */
  private lockedIndex = new Map<string, string>();
  private bonds = new Map<string, OrganizerBondRecord>();
  private noShowResults = new Map<string, NoShowSettlementResult>();
  private revealCancelResults = new Map<string, MissingRevealCancelResult>();
  private platformDust = new Map<string, bigint>();
  private organizerCredits = new Map<string, bigint>();

  constructor(private readonly opts: DepositServiceOptions = {}) {
    this.startingBalance = parseMec(opts.startingBalanceMec ?? DEMO_STARTING_BALANCE_MEC);
    this.chainMirror = opts.chainMirror ?? NOOP_CHAIN_MIRROR;
    this.now = opts.now ?? (() => new Date());
    this.isDemoMoney = opts.isDemoMoney ?? true;
  }

  // ---------------------------------------------------------------- ledger

  private balanceUnits(userId: string): bigint {
    let b = this.balances.get(userId);
    if (b === undefined) {
      b = this.startingBalance;
      this.balances.set(userId, b);
    }
    return b;
  }

  private credit(userId: string, units: bigint): void {
    this.balances.set(userId, this.balanceUnits(userId) + units);
  }

  private debit(userId: string, units: bigint): void {
    const bal = this.balanceUnits(userId);
    if (bal < units) {
      throw new DepositServiceError(
        409,
        'INSUFFICIENT_DEMO_BALANCE',
        `Demo 模擬餘額不足：需要 ${formatMec(units)} MEC，目前餘額 ${formatMec(bal)} MEC`
      );
    }
    this.balances.set(userId, bal - units);
  }

  balanceOf(userId: string): string {
    return formatMec(this.balanceUnits(userId));
  }

  canAfford(userId: string, amountMec: string): boolean {
    return this.balanceUnits(userId) >= parseMec(amountMec);
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private mirror(movement: DepositMovement, onHash?: (hash: string) => void): void {
    Promise.resolve()
      .then(() => this.chainMirror.mirror(movement))
      .then((res) => {
        if (res && res.chainTxHash && onHash) onHash(res.chainTxHash);
      })
      .catch((err) => this.opts.onMirrorError?.(err, movement));
  }

  // ---------------------------------------------------------------- participant deposits

  getLocked(eventId: string, participantKey: string): DepositRecord | undefined {
    const id = this.lockedIndex.get(key(eventId, participantKey));
    return id ? { ...this.deposits.get(id)! } : undefined;
  }

  /** Latest deposit record (any status) of a participant in an event. */
  getLatest(eventId: string, participantKey: string): DepositRecord | undefined {
    let latest: DepositRecord | undefined;
    for (const d of this.deposits.values()) {
      if (d.eventId === eventId && d.participantKey === participantKey) latest = d;
    }
    return latest ? { ...latest } : undefined;
  }

  /**
   * Locks the event deposit for a participant. Reuses an existing LOCKED deposit (one per participant
   * per event: a lottery deposit carries over to the order). Returns null when deposits are disabled.
   */
  lockDeposit(params: {
    eventId: string;
    userId: string;
    participantKey: string;
    amountMec: string;
    source: DepositSource;
  }): { deposit: DepositRecord | null; created: boolean } {
    const amount = parseMec(params.amountMec);
    if (amount === 0n) return { deposit: null, created: false };
    const existing = this.getLocked(params.eventId, params.participantKey);
    if (existing) return { deposit: existing, created: false };

    this.debit(params.userId, amount);
    const rec: DepositRecord = {
      id: crypto.randomUUID(),
      eventId: params.eventId,
      userId: params.userId,
      participantKey: params.participantKey,
      source: params.source,
      amountMec: formatMec(amount),
      status: 'LOCKED',
      lockedAtIso: this.nowIso(),
    };
    this.deposits.set(rec.id, rec);
    this.lockedIndex.set(key(rec.eventId, rec.participantKey), rec.id);
    this.mirror({ kind: 'DEPOSIT_LOCKED', deposit: { ...rec } }, (h) => (rec.chainTxHash = h));
    return { deposit: { ...rec }, created: true };
  }

  /** Undoes a lock that was just created when the operation it backed failed (no refund record). */
  rollbackLock(depositId: string): void {
    const rec = this.deposits.get(depositId);
    if (!rec || rec.status !== 'LOCKED') return;
    this.deposits.delete(depositId);
    this.lockedIndex.delete(key(rec.eventId, rec.participantKey));
    this.credit(rec.userId, parseMec(rec.amountMec));
  }

  /**
   * Refunds the participant's LOCKED deposit. Idempotent: returns null when nothing is locked
   * (already refunded or forfeited), so a deposit is never refunded twice.
   */
  refund(eventId: string, participantKey: string, reason: DepositSettleReason): DepositRecord | null {
    const id = this.lockedIndex.get(key(eventId, participantKey));
    if (!id) return null;
    const rec = this.deposits.get(id)!;
    rec.status = 'REFUNDED';
    rec.settleReason = reason;
    rec.settledAtIso = this.nowIso();
    this.lockedIndex.delete(key(eventId, participantKey));
    this.credit(rec.userId, parseMec(rec.amountMec));
    this.mirror({ kind: 'DEPOSIT_REFUNDED', deposit: { ...rec } }, (h) => (rec.chainTxHash = h));
    return { ...rec };
  }

  private forfeit(id: string): bigint {
    const rec = this.deposits.get(id)!;
    rec.status = 'FORFEITED';
    rec.settleReason = 'NO_SHOW';
    rec.settledAtIso = this.nowIso();
    this.lockedIndex.delete(key(rec.eventId, rec.participantKey));
    this.mirror({ kind: 'DEPOSIT_FORFEITED', deposit: { ...rec } }, (h) => (rec.chainTxHash = h));
    return parseMec(rec.amountMec);
  }

  private addBonus(rec: DepositRecord, units: bigint): void {
    if (units === 0n) return;
    rec.bonusMec = formatMec(parseMec(rec.bonusMec ?? '0') + units);
    this.credit(rec.userId, units);
    this.mirror({ kind: 'DEPOSIT_BONUS', deposit: { ...rec } }, (h) => (rec.chainTxHash = h));
  }

  private addDust(eventId: string, units: bigint): void {
    if (units === 0n) return;
    this.platformDust.set(eventId, (this.platformDust.get(eventId) ?? 0n) + units);
  }

  listByUser(userId: string): DepositRecord[] {
    return [...this.deposits.values()]
      .filter((d) => d.userId === userId)
      .map((d) => ({ ...d }))
      .reverse();
  }

  listByEvent(eventId: string): DepositRecord[] {
    return [...this.deposits.values()].filter((d) => d.eventId === eventId).map((d) => ({ ...d }));
  }

  // ---------------------------------------------------------------- organizer bond

  getBond(eventId: string): OrganizerBondRecord | undefined {
    const b = this.bonds.get(eventId);
    return b ? { ...b } : undefined;
  }

  /** Locks the organizer bond when the seed commitment is published. Idempotent per event. */
  lockBond(params: {
    eventId: string;
    organizerId: string;
    amountMec: string;
    revealDeadline: string;
  }): OrganizerBondRecord | null {
    const existing = this.bonds.get(params.eventId);
    if (existing) return { ...existing };
    const amount = parseMec(params.amountMec);
    if (amount === 0n) return null;
    this.debit(params.organizerId, amount);
    const bond: OrganizerBondRecord = {
      eventId: params.eventId,
      organizerId: params.organizerId,
      amountMec: formatMec(amount),
      status: 'LOCKED',
      revealDeadline: params.revealDeadline,
      lockedAtIso: this.nowIso(),
    };
    this.bonds.set(params.eventId, bond);
    this.mirror({ kind: 'BOND_LOCKED', bond: { ...bond } }, (h) => (bond.chainTxHash = h));
    return { ...bond };
  }

  /** Returns a LOCKED bond to the organizer (lottery executed before the deadline). Idempotent. */
  returnBond(eventId: string): OrganizerBondRecord | null {
    const bond = this.bonds.get(eventId);
    if (!bond) return null;
    if (bond.status !== 'LOCKED') return { ...bond };
    bond.status = 'RETURNED';
    bond.settledAtIso = this.nowIso();
    this.credit(bond.organizerId, parseMec(bond.amountMec));
    this.mirror({ kind: 'BOND_RETURNED', bond: { ...bond } }, (h) => (bond.chainTxHash = h));
    return { ...bond };
  }

  // ---------------------------------------------------------------- §3 missing reveal

  getMissingRevealResult(eventId: string): MissingRevealCancelResult | undefined {
    const r = this.revealCancelResults.get(eventId);
    return r ? { ...r } : undefined;
  }

  /**
   * Organizer missed revealDeadline: refunds every lottery deposit (MISSING_REVEAL), slashes the bond and
   * splits it evenly over all registrants as bonusMec (dust to the platform). Idempotent: a second call
   * returns the stored result with alreadySettled=true.
   *
   * `stillBacksPurchase(pKey)` keeps a lottery deposit locked when it also backs a live order / ticket
   * (Hybrid: the same person bought through FastPass); that participant still gets the bond share.
   */
  cancelMissingReveal(params: {
    eventId: string;
    registrants: Array<{ participantKey: string; userId: string }>;
    stillBacksPurchase?: (participantKey: string) => boolean;
  }): { result: MissingRevealCancelResult; alreadySettled: boolean } {
    const stored = this.revealCancelResults.get(params.eventId);
    if (stored) return { result: { ...stored }, alreadySettled: true };

    let refundedCount = 0;
    for (const id of [...this.lockedIndex.values()]) {
      const rec = this.deposits.get(id)!;
      if (rec.eventId !== params.eventId || rec.source !== 'LOTTERY_REGISTRATION') continue;
      if (params.stillBacksPurchase?.(rec.participantKey)) continue;
      this.refund(rec.eventId, rec.participantKey, 'MISSING_REVEAL');
      refundedCount++;
    }

    let slashed = 0n;
    let share = 0n;
    let dust = 0n;
    const bond = this.bonds.get(params.eventId);
    if (bond && bond.status === 'LOCKED') {
      bond.status = 'SLASHED';
      bond.settledAtIso = this.nowIso();
      slashed = parseMec(bond.amountMec);
      ({ share, dust } = splitMec(slashed, params.registrants.length));
      for (const r of params.registrants) {
        this.addBonus(this.depositForPayout(params.eventId, r, 'MISSING_REVEAL'), share);
      }
      this.addDust(params.eventId, dust);
      this.mirror({ kind: 'BOND_SLASHED', bond: { ...bond } }, (h) => (bond.chainTxHash = h));
    }

    const result: MissingRevealCancelResult = {
      eventId: params.eventId,
      status: 'CANCELLED_MISSING_REVEAL',
      registrantCount: params.registrants.length,
      refundedCount,
      bondSlashedMec: formatMec(slashed),
      perParticipantBonusMec: formatMec(share),
      platformDustMec: formatMec(dust),
      settledAtIso: this.nowIso(),
    };
    this.revealCancelResults.set(params.eventId, result);
    this.mirror({ kind: 'MISSING_REVEAL_CANCELLED', result: { ...result } });
    return { result: { ...result }, alreadySettled: false };
  }

  /**
   * The record that carries a participant's payout: their latest deposit for the event, or (when the
   * event has no deposit) a zero-amount REFUNDED record so the bonus is still visible and auditable.
   */
  private depositForPayout(
    eventId: string,
    r: { participantKey: string; userId: string },
    reason: DepositSettleReason
  ): DepositRecord {
    let latest: DepositRecord | undefined;
    for (const d of this.deposits.values()) {
      if (d.eventId === eventId && d.participantKey === r.participantKey) latest = d;
    }
    if (latest) return latest;
    const now = this.nowIso();
    const rec: DepositRecord = {
      id: crypto.randomUUID(),
      eventId,
      userId: r.userId,
      participantKey: r.participantKey,
      source: 'LOTTERY_REGISTRATION',
      amountMec: '0',
      status: 'REFUNDED',
      settleReason: reason,
      lockedAtIso: now,
      settledAtIso: now,
    };
    this.deposits.set(rec.id, rec);
    return rec;
  }

  // ---------------------------------------------------------------- §4 no-show settlement

  getNoShowResult(eventId: string): NoShowSettlementResult | undefined {
    const r = this.noShowResults.get(eventId);
    return r ? { ...r } : undefined;
  }

  /**
   * Settles every still-LOCKED deposit of an event after it ended. `classify` decides per deposit:
   * NO_SHOW (held a valid ticket, never checked in) -> FORFEITED; anything else -> REFUNDED with that
   * reason (e.g. QUALIFICATION_EXPIRED for a winner who never paid). The forfeited pool goes to ATTENDED
   * participants (TO_ATTENDEES, falling back to the organizer when nobody attended) or to the organizer.
   * Idempotent: a second call returns the stored result with alreadySettled=true.
   */
  settleNoShows(params: {
    eventId: string;
    policy: NoShowPolicy;
    organizerId: string;
    classify: (deposit: DepositRecord) => NoShowClassification;
  }): { result: NoShowSettlementResult; alreadySettled: boolean } {
    const stored = this.noShowResults.get(params.eventId);
    if (stored) return { result: { ...stored }, alreadySettled: true };

    let forfeitedCount = 0;
    let forfeited = 0n;
    let refundedCount = 0;
    for (const id of [...this.lockedIndex.values()]) {
      const rec = this.deposits.get(id)!;
      if (rec.eventId !== params.eventId) continue;
      const verdict = params.classify({ ...rec });
      if (verdict === 'NO_SHOW') {
        forfeited += this.forfeit(id);
        forfeitedCount++;
      } else {
        this.refund(rec.eventId, rec.participantKey, verdict);
        refundedCount++;
      }
    }

    const attendees = [...this.deposits.values()].filter(
      (d) =>
        d.eventId === params.eventId &&
        d.status === 'REFUNDED' &&
        d.settleReason === 'ATTENDED' &&
        d.amountMec !== '0'
    );
    let share = 0n;
    let dust = 0n;
    let toOrganizer = 0n;
    if (params.policy === 'TO_ATTENDEES' && attendees.length > 0) {
      ({ share, dust } = splitMec(forfeited, attendees.length));
      for (const a of attendees) this.addBonus(a, share);
      this.addDust(params.eventId, dust);
    } else {
      toOrganizer = forfeited;
      if (toOrganizer > 0n) {
        this.credit(params.organizerId, toOrganizer);
        this.organizerCredits.set(
          params.eventId,
          (this.organizerCredits.get(params.eventId) ?? 0n) + toOrganizer
        );
      }
    }

    const result: NoShowSettlementResult = {
      eventId: params.eventId,
      policy: params.policy,
      forfeitedCount,
      forfeitedMec: formatMec(forfeited),
      perAttendeeBonusMec: formatMec(share),
      attendeeCount: attendees.length,
      toOrganizerMec: formatMec(toOrganizer),
      platformDustMec: formatMec(dust),
      refundedCount,
      settledAtIso: this.nowIso(),
    };
    this.noShowResults.set(params.eventId, result);
    this.mirror({ kind: 'NO_SHOWS_SETTLED', result: { ...result } });
    return { result: { ...result }, alreadySettled: false };
  }

  // ---------------------------------------------------------------- summary

  summary(params: {
    eventId: string;
    settings: DepositSettings;
    revealOverdue: boolean;
    simulatedNowIso?: string;
  }): EventDepositSummary {
    const all = this.listByEvent(params.eventId).filter((d) => d.amountMec !== '0' || d.bonusMec);
    const real = all.filter((d) => d.amountMec !== '0');
    const sum = (list: DepositRecord[], pick: (d: DepositRecord) => string | undefined) =>
      formatMec(list.reduce((acc, d) => acc + parseMec(pick(d) ?? '0'), 0n));
    const locked = real.filter((d) => d.status === 'LOCKED');
    const refunded = real.filter((d) => d.status === 'REFUNDED');
    const forfeited = real.filter((d) => d.status === 'FORFEITED');
    const missingRevealResult = this.getMissingRevealResult(params.eventId);
    const noShowResult = this.getNoShowResult(params.eventId);
    return {
      eventId: params.eventId,
      settings: params.settings,
      lockedCount: locked.length,
      lockedMec: sum(locked, (d) => d.amountMec),
      refundedCount: refunded.length,
      forfeitedCount: forfeited.length,
      forfeitedMec: sum(forfeited, (d) => d.amountMec),
      bond: this.getBond(params.eventId),
      noShowSettled: Boolean(noShowResult),
      revealOverdue: params.revealOverdue,
      refundedMec: sum(refunded, (d) => d.amountMec),
      bonusPaidMec: sum(all, (d) => d.bonusMec),
      toOrganizerMec: formatMec(this.organizerCredits.get(params.eventId) ?? 0n),
      platformDustMec: formatMec(this.platformDust.get(params.eventId) ?? 0n),
      lotteryCancelled: Boolean(missingRevealResult),
      missingRevealResult,
      noShowResult,
      simulatedNowIso: params.simulatedNowIso,
    };
  }
}
