export type LegacyOrderStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'TIMEOUT' | 'CANCELLED';

export interface MockOrder {
  orderId: string;
  reservationId: string;
  eventId: string;
  participantKey: string;
  ticketTier: string;
  amountCents: number;
  status: LegacyOrderStatus;
  demoNotice: string;
}

export type LegacyTicketStatus = 'ACTIVE' | 'CHECKED_IN' | 'REVOKED' | 'EXPIRED';

export interface IssuedTicket {
  ticketId: string;
  orderId: string;
  eventId: string;
  ownerParticipantKey: string;
  status: LegacyTicketStatus;
  tokenVersion: number;
  expiresAtMs: number;
}

export interface SignedQrPayload {
  ticketId: string;
  nonce: string;
  tokenVersion: number;
  signature: string;
}
