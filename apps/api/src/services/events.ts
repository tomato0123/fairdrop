import crypto from 'node:crypto';
import {
  canEditAllocationRules,
  canTransitionEventStatus,
  computeCanonicalSettingsHash,
  type AllocationMode,
  type EventStatus,
} from '@fairdrop/shared';

export interface TicketTypeInput {
  name: string;
  price: string;
  totalQuantity: number;
  maxPerUser: number;
  fastPassQuota: number;
  lotteryQuota: number;
}

export interface EventRecord {
  id: string;
  organizerId: string;
  title: string;
  description: string;
  coverImage?: string;
  venue: string;
  category: string;
  eventDate: string;
  allocationMode: AllocationMode;
  status: EventStatus;
  settingsHash: `0x${string}`;
  requireMeId: boolean;
  paymentTtlSec: number;
  regOpensAt?: string;
  regClosesAt?: string;
  salesOpensAt?: string;
  salesClosesAt?: string;
  allowTransfer: boolean;
  maxTransfers: number;
  timeoutPolicy: 'FASTPASS_WAITLIST' | 'LOTTERY_POOL';
  anchorOnChain: boolean;
  ticketTypes: Array<TicketTypeInput & { id: string }>;
  createdAt: string;
}

export class EventServiceError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export interface CreateEventInput {
  organizerId: string;
  title: string;
  description: string;
  coverImage?: string;
  venue: string;
  category?: string;
  eventDate: string;
  allocationMode: AllocationMode;
  requireMeId?: boolean;
  paymentTtlSec?: number;
  regOpensAt?: string;
  regClosesAt?: string;
  salesOpensAt?: string;
  salesClosesAt?: string;
  allowTransfer?: boolean;
  maxTransfers?: number;
  timeoutPolicy?: 'FASTPASS_WAITLIST' | 'LOTTERY_POOL';
  anchorOnChain?: boolean;
  ticketTypes: TicketTypeInput[];
}

export class EventService {
  private events = new Map<string, EventRecord>();

  private validatePoolsAndSchedule(input: {
    allocationMode: AllocationMode;
    ticketTypes: TicketTypeInput[];
    regOpensAt?: string;
    regClosesAt?: string;
    salesOpensAt?: string;
    salesClosesAt?: string;
  }): void {
    if (input.ticketTypes.length === 0) {
      throw new EventServiceError(400, 'INVALID_TICKET_TYPES', 'At least one ticket type is required');
    }

    for (const tt of input.ticketTypes) {
      if (tt.totalQuantity <= 0 || tt.maxPerUser <= 0) {
        throw new EventServiceError(400, 'INVALID_QUANTITY', 'Quantities must be positive');
      }
      if (tt.fastPassQuota < 0 || tt.lotteryQuota < 0) {
        throw new EventServiceError(400, 'INVALID_POOL_QUOTA', 'Pool quotas cannot be negative');
      }
      if (tt.fastPassQuota + tt.lotteryQuota > tt.totalQuantity) {
        throw new EventServiceError(
          400,
          'POOL_QUOTA_EXCEEDS_TOTAL',
          `Pool sum (${tt.fastPassQuota + tt.lotteryQuota}) exceeds totalQuantity (${tt.totalQuantity})`
        );
      }
      if (input.allocationMode === 'FASTPASS' && tt.lotteryQuota !== 0) {
        throw new EventServiceError(400, 'INVALID_POOL_FOR_MODE', 'FASTPASS mode cannot have lotteryQuota');
      }
      if (input.allocationMode === 'LUCKYDRAW' && tt.fastPassQuota !== 0) {
        throw new EventServiceError(400, 'INVALID_POOL_FOR_MODE', 'LUCKYDRAW mode cannot have fastPassQuota');
      }
      if (input.allocationMode === 'HYBRID' && tt.fastPassQuota + tt.lotteryQuota !== tt.totalQuantity) {
        throw new EventServiceError(
          400,
          'HYBRID_POOL_MISMATCH',
          'HYBRID mode requires fastPassQuota + lotteryQuota === totalQuantity'
        );
      }
    }

    if (input.regOpensAt && input.regClosesAt && new Date(input.regClosesAt) <= new Date(input.regOpensAt)) {
      throw new EventServiceError(400, 'INVALID_SCHEDULE', 'regClosesAt must be after regOpensAt');
    }
    if (input.salesOpensAt && input.salesClosesAt && new Date(input.salesClosesAt) <= new Date(input.salesOpensAt)) {
      throw new EventServiceError(400, 'INVALID_SCHEDULE', 'salesClosesAt must be after salesOpensAt');
    }
  }

  private computeHash(ev: Omit<EventRecord, 'settingsHash'>): `0x${string}` {
    return computeCanonicalSettingsHash({
      title: ev.title,
      venue: ev.venue,
      eventDateIso: ev.eventDate,
      allocationMode: ev.allocationMode,
      requireMeId: ev.requireMeId,
      paymentTtlSec: ev.paymentTtlSec,
      allowTransfer: ev.allowTransfer,
      maxTransfers: ev.maxTransfers,
      timeoutPolicy: ev.timeoutPolicy,
      ticketTypes: ev.ticketTypes.map((t) => ({
        name: t.name,
        price: t.price,
        totalQuantity: t.totalQuantity,
        maxPerUser: t.maxPerUser,
        fastPassQuota: t.fastPassQuota,
        lotteryQuota: t.lotteryQuota,
      })),
    });
  }

  createEvent(input: CreateEventInput): EventRecord {
    this.validatePoolsAndSchedule(input);

    const base: Omit<EventRecord, 'settingsHash'> = {
      id: crypto.randomUUID(),
      organizerId: input.organizerId,
      title: input.title,
      description: input.description,
      coverImage: input.coverImage,
      venue: input.venue,
      category: input.category ?? 'CONCERT',
      eventDate: input.eventDate,
      allocationMode: input.allocationMode,
      status: 'DRAFT',
      requireMeId: input.requireMeId ?? true,
      paymentTtlSec: input.paymentTtlSec ?? 900,
      regOpensAt: input.regOpensAt,
      regClosesAt: input.regClosesAt,
      salesOpensAt: input.salesOpensAt,
      salesClosesAt: input.salesClosesAt,
      allowTransfer: input.allowTransfer ?? true,
      maxTransfers: input.maxTransfers ?? 1,
      timeoutPolicy: input.timeoutPolicy ?? 'FASTPASS_WAITLIST',
      anchorOnChain: input.anchorOnChain ?? true,
      ticketTypes: input.ticketTypes.map((t) => ({ ...t, id: crypto.randomUUID() })),
      createdAt: new Date().toISOString(),
    };

    const record: EventRecord = {
      ...base,
      settingsHash: this.computeHash(base),
    };
    this.events.set(record.id, record);
    return record;
  }

  listEvents(filters?: {
    status?: EventStatus;
    allocationMode?: AllocationMode;
    category?: string;
    search?: string;
    page?: number;
    limit?: number;
  }): { items: EventRecord[]; total: number } {
    let items = [...this.events.values()];
    if (filters?.status) items = items.filter((e) => e.status === filters.status);
    if (filters?.allocationMode) {
      items = items.filter((e) => e.allocationMode === filters.allocationMode);
    }
    if (filters?.category) items = items.filter((e) => e.category === filters.category);
    if (filters?.search) {
      const q = filters.search.toLowerCase();
      items = items.filter(
        (e) => e.title.toLowerCase().includes(q) || e.venue.toLowerCase().includes(q)
      );
    }
    const total = items.length;
    const page = Math.max(1, filters?.page ?? 1);
    const limit = Math.min(50, Math.max(1, filters?.limit ?? 20));
    const start = (page - 1) * limit;
    return { items: items.slice(start, start + limit), total };
  }

  getEvent(id: string): EventRecord {
    const ev = this.events.get(id);
    if (!ev) throw new EventServiceError(404, 'EVENT_NOT_FOUND', 'Event not found');
    return ev;
  }

  updateEvent(
    id: string,
    actorId: string,
    patch: Partial<Omit<CreateEventInput, 'organizerId'>>
  ): EventRecord {
    const existing = this.getEvent(id);
    if (existing.organizerId !== actorId) {
      throw new EventServiceError(403, 'FORBIDDEN', 'Only organizer can update event');
    }

    const touchesAllocation =
      patch.allocationMode !== undefined ||
      patch.ticketTypes !== undefined ||
      patch.timeoutPolicy !== undefined ||
      patch.requireMeId !== undefined;

    if (touchesAllocation && !canEditAllocationRules(existing.status)) {
      throw new EventServiceError(
        409,
        'ALLOCATION_RULES_LOCKED',
        `Cannot modify allocation rules when event status is ${existing.status}`
      );
    }

    const merged: Omit<EventRecord, 'settingsHash'> = {
      ...existing,
      ...patch,
      ticketTypes: patch.ticketTypes
        ? patch.ticketTypes.map((t) => ({ ...t, id: crypto.randomUUID() }))
        : existing.ticketTypes,
    };

    this.validatePoolsAndSchedule(merged);

    const updated: EventRecord = {
      ...merged,
      settingsHash: this.computeHash(merged),
    };
    this.events.set(id, updated);
    return updated;
  }

  publishEvent(id: string, actorId: string): EventRecord {
    const existing = this.getEvent(id);
    if (existing.organizerId !== actorId) {
      throw new EventServiceError(403, 'FORBIDDEN', 'Only organizer can publish event');
    }
    if (!canTransitionEventStatus(existing.status, 'PUBLISHED')) {
      throw new EventServiceError(
        409,
        'INVALID_STATUS_TRANSITION',
        `Cannot publish event from status ${existing.status}`
      );
    }
    const published: EventRecord = {
      ...existing,
      status: 'PUBLISHED',
      settingsHash: this.computeHash(existing),
    };
    this.events.set(id, published);
    return published;
  }

  transitionStatus(id: string, nextStatus: EventStatus): EventRecord {
    const existing = this.getEvent(id);
    if (!canTransitionEventStatus(existing.status, nextStatus)) {
      throw new EventServiceError(
        409,
        'INVALID_STATUS_TRANSITION',
        `Invalid transition ${existing.status} -> ${nextStatus}`
      );
    }
    const updated = { ...existing, status: nextStatus };
    this.events.set(id, updated);
    return updated;
  }
}
