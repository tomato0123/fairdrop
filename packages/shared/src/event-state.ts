import type { EventStatus } from './enums.js';

const ALLOWED_TRANSITIONS: Record<EventStatus, readonly EventStatus[]> = {
  DRAFT: ['PUBLISHED', 'CANCELLED'],
  PUBLISHED: ['UPCOMING', 'REGISTRATION_OPEN', 'SALES_OPEN', 'CANCELLED'],
  UPCOMING: ['REGISTRATION_OPEN', 'SALES_OPEN', 'CANCELLED'],
  REGISTRATION_OPEN: ['REGISTRATION_CLOSED', 'SALES_OPEN', 'CANCELLED'],
  SALES_OPEN: ['SOLD_OUT', 'COMPLETED', 'REGISTRATION_CLOSED', 'CANCELLED'],
  REGISTRATION_CLOSED: ['DRAWING', 'PAYMENT_OPEN', 'COMPLETED', 'CANCELLED'],
  DRAWING: ['RESULT_PUBLISHED', 'CANCELLED'],
  RESULT_PUBLISHED: ['PAYMENT_OPEN', 'COMPLETED', 'CANCELLED'],
  PAYMENT_OPEN: ['SOLD_OUT', 'COMPLETED', 'CANCELLED'],
  SOLD_OUT: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

export function canTransitionEventStatus(from: EventStatus, to: EventStatus): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export function canEditAllocationRules(status: EventStatus): boolean {
  return status === 'DRAFT';
}
