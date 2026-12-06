/**
 * Shared types for the PDF v1 mechanisms: participant deposit, organizer bond,
 * no-show forfeiture, resale price cap, rotating QR and purchase qualification.
 * Spec: docs/SPEC_DEPOSIT_BOND.md. The API returns these shapes; the web app renders them.
 * Amounts are decimal MEC strings (e.g. "50", "12.5") to avoid float rounding.
 */

/** Where forfeited no-show deposits go. */
export type NoShowPolicy = 'TO_ORGANIZER' | 'TO_ATTENDEES';

/** Event-level settings added on top of EventRecord (all included in settingsHash). */
export interface DepositSettings {
  /** Deposit each participant locks; "0" disables deposits for the event. */
  depositAmountMec: string;
  /** Bond the organizer locks when committing a lottery seed; "0" disables it. */
  organizerBondMec: string;
  /** ISO time by which the lottery must be executed (seed revealed). Lottery modes only. */
  revealDeadline?: string;
  noShowPolicy: NoShowPolicy;
  /** When true, a transfer's asking price may not exceed the ticket's face value. */
  resalePriceCap: boolean;
  /** QR codes rotate every N seconds; a screenshot older than that is rejected. */
  qrRotationSec: number;
}

export const DEFAULT_DEPOSIT_SETTINGS: DepositSettings = {
  depositAmountMec: '0',
  organizerBondMec: '0',
  noShowPolicy: 'TO_ATTENDEES',
  resalePriceCap: true,
  qrRotationSec: 30,
};

export type DepositStatus = 'LOCKED' | 'REFUNDED' | 'FORFEITED';

/** Why a deposit left the LOCKED state. */
export type DepositSettleReason =
  | 'NOT_SELECTED' // lottery loser: refunded automatically when the draw is executed
  | 'ATTENDED' // checked in at the venue: refunded
  | 'NO_SHOW' // held a valid ticket but never checked in: forfeited after the event
  | 'QUALIFICATION_EXPIRED' // won or got through the queue but never paid: refunded
  | 'ORDER_CANCELLED' // cancelled or expired a pending order: refunded
  | 'TRANSFERRED' // ticket handed to someone else, who locked their own deposit: refunded
  | 'MISSING_REVEAL'; // organizer never revealed the seed before revealDeadline: refunded + bond share

/** Where a deposit was locked. */
export type DepositSource = 'LOTTERY_REGISTRATION' | 'ORDER' | 'TRANSFER';

export interface DepositRecord {
  id: string;
  eventId: string;
  userId: string;
  participantKey: string;
  source: DepositSource;
  amountMec: string;
  status: DepositStatus;
  settleReason?: DepositSettleReason;
  /** Extra MEC paid to this participant: bond share (MISSING_REVEAL) or no-show pool share (TO_ATTENDEES). */
  bonusMec?: string;
  lockedAtIso: string;
  settledAtIso?: string;
  /** Set when the movement was mirrored to the FairDropEscrow contract. */
  chainTxHash?: string;
  /** Added by the API for display (GET /api/me/deposits). */
  eventTitle?: string;
}

export type BondStatus = 'LOCKED' | 'RETURNED' | 'SLASHED';

export interface OrganizerBondRecord {
  eventId: string;
  organizerId: string;
  amountMec: string;
  status: BondStatus;
  revealDeadline: string;
  lockedAtIso: string;
  settledAtIso?: string;
  chainTxHash?: string;
}

/** GET /api/events/:id/deposits/summary (public). */
export interface EventDepositSummary {
  eventId: string;
  settings: DepositSettings;
  lockedCount: number;
  lockedMec: string;
  refundedCount: number;
  forfeitedCount: number;
  forfeitedMec: string;
  bond?: OrganizerBondRecord;
  /** True once the organizer (or anyone, after the deadline) ran no-show settlement. */
  noShowSettled: boolean;
  /** True when revealDeadline has passed without a reveal; anyone may then cancel. */
  revealOverdue: boolean;
  /** Sum of refunded deposit amounts (excluding bonuses). */
  refundedMec?: string;
  /** Bond shares + no-show pool shares paid out to participants. */
  bonusPaidMec?: string;
  /** Forfeited no-show deposits that went to the organizer. */
  toOrganizerMec?: string;
  /** Indivisible remainders of bond / no-show splits, kept by the platform. */
  platformDustMec?: string;
  /** True once cancel-missing-reveal ran for this event. */
  lotteryCancelled?: boolean;
  missingRevealResult?: MissingRevealCancelResult;
  noShowResult?: NoShowSettlementResult;
  /** Demo time travel only: the simulated "now" used for this event's deadlines. */
  simulatedNowIso?: string;
}

/** POST /api/events/:id/settle-no-shows (also returned with 409 ALREADY_SETTLED). */
export interface NoShowSettlementResult {
  eventId: string;
  policy: NoShowPolicy;
  forfeitedCount: number;
  forfeitedMec: string;
  /** Share each ATTENDED participant received (TO_ATTENDEES); "0" otherwise. */
  perAttendeeBonusMec: string;
  attendeeCount: number;
  toOrganizerMec: string;
  platformDustMec: string;
  /** Locked deposits without a ticket (never bought / never selected) refunded during settlement. */
  refundedCount: number;
  settledAtIso: string;
}

/** POST /api/events/:id/lottery/cancel-missing-reveal (also returned with 409 ALREADY_SETTLED). */
export interface MissingRevealCancelResult {
  eventId: string;
  status: 'CANCELLED_MISSING_REVEAL';
  registrantCount: number;
  refundedCount: number;
  bondSlashedMec: string;
  perParticipantBonusMec: string;
  platformDustMec: string;
  settledAtIso: string;
}

/** GET /api/me/deposits (session). Demo mode keeps a simulated MEC balance per user. */
export interface MyDepositsResponse {
  demoBalanceMec: string;
  isDemoMoney: boolean;
  deposits: DepositRecord[];
}

/** Rotating QR token returned by GET /api/tickets/:id/qr. */
export interface RotatingQrToken {
  ticketId: string;
  nonce: string;
  tokenVersion: number;
  issuedAtMs: number;
  expiresAtMs: number;
  signature: string;
}

/** Why POST /api/orders refused a buyer (HTTP 403/409 `error` field). */
export type PurchaseRefusal =
  | 'ME_ID_REQUIRED' // event.requireMeId and the user has no verified ME ID
  | 'NOT_QUALIFIED' // no active queue slot (FastPass) and not a lottery winner / promoted waitlist
  | 'MAX_PER_USER_EXCEEDED' // would exceed ticketType.maxPerUser for this participantKey
  | 'INSUFFICIENT_DEMO_BALANCE'; // cannot lock the deposit

/** Errors added to existing endpoints by this spec. */
export type DepositErrorCode =
  | PurchaseRefusal
  | 'PRICE_CAP_EXCEEDED' // transfer askPriceCents > face value while resalePriceCap is on
  | 'QR_EXPIRED' // rotating QR older than qrRotationSec (+5 s grace)
  | 'REVEAL_NOT_OVERDUE' // cancel-missing-reveal before revealDeadline
  | 'EVENT_NOT_ENDED' // settle-no-shows before the event date
  | 'ALREADY_SETTLED';
