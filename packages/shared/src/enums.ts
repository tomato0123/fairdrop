export type UserRole = 'PARTICIPANT' | 'ORGANIZER' | 'ADMIN';

export type AllocationMode = 'FASTPASS' | 'HYBRID' | 'LUCKYDRAW';

export type EventStatus =
  | 'DRAFT'
  | 'PUBLISHED'
  | 'UPCOMING'
  | 'REGISTRATION_OPEN'
  | 'SALES_OPEN'
  | 'REGISTRATION_CLOSED'
  | 'DRAWING'
  | 'RESULT_PUBLISHED'
  | 'PAYMENT_OPEN'
  | 'SOLD_OUT'
  | 'COMPLETED'
  | 'CANCELLED';

export type QueueStatus =
  | 'WAITING'
  | 'PROCESSING'
  | 'PURCHASE_AVAILABLE'
  | 'RESERVED'
  | 'SOLD_OUT'
  | 'WAITLISTED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'ABANDONED';

export type SeatStatus = 'AVAILABLE' | 'RESERVED' | 'SOLD';

export type QuotaReleaseReason =
  | 'USER_LEFT_QUEUE'
  | 'QUEUE_HEARTBEAT_ABANDONED'
  | 'QUALIFICATION_EXPIRED'
  | 'USER_CANCELLED_ORDER'
  | 'PAYMENT_TIMEOUT'
  | 'WAITLIST_TIMEOUT';

export type OrderStatus =
  | 'CREATED'
  | 'PENDING'
  | 'SUCCESS'
  | 'FAILED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'REFUNDED';

export type TicketStatus =
  | 'ISSUED'
  | 'VALID'
  | 'USED'
  | 'TRANSFERRED'
  | 'REVOKED'
  | 'EXPIRED';

export type LotteryRunStatus =
  | 'CREATED'
  | 'COMMIT_PUBLISHED'
  | 'REGISTRATION_OPEN'
  | 'PARTICIPANTS_LOCKED'
  | 'BEACON_FIXED'
  | 'REVEAL_PENDING'
  | 'RANDOMNESS_VERIFIED'
  | 'COMPLETED'
  | 'CANCELLED_MISSING_REVEAL'
  | 'CANCELLED_INVALID_REVEAL'
  | 'CANCELLED_INVALID_BEACON'
  | 'CANCELLED_INVALID_PARTICIPANT_ROOT';

export type IdentityVerificationStatus = 'ACTIVE' | 'INACTIVE' | 'UNKNOWN';
/** ME_REST: looked up directly on the ME Hub REST API (ME_ID_MODE=rest), no SDK. */
export type IdentitySource = 'ME_SDK' | 'ME_REST' | 'DEMO';

export type AttestationStatus = 'ISSUED' | 'CONSUMED' | 'REVOKED' | 'EXPIRED';

export type BlockchainRecordStatus =
  | 'QUEUED'
  | 'SUBMITTED'
  | 'PENDING'
  | 'CONFIRMED'
  | 'FAILED'
  | 'TIMEOUT';

export const MOCK_PAYMENT_NOTICE = 'Demo 模擬付款，不會產生真實金錢交易。' as const;
