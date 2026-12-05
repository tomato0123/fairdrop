export interface SignedQueueToken {
  eventId: string;
  participantKey: string;
  sequence: number;
  expiryMs: number;
  signature: string;
}

export type ReservationStatus = 'RESERVED' | 'WAITLISTED' | 'PAID' | 'EXPIRED' | 'CANCELLED';

export interface FastPassReservation {
  reservationId: string;
  eventId: string;
  participantKey: string;
  sequence: number;
  status: ReservationStatus;
  expiresAtMs: number;
  orderId?: string;
}
