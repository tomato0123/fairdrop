import crypto from 'node:crypto';
import {
  canEditAllocationRules,
  canTransitionEventStatus,
  computeCanonicalSettingsHash,
  DEFAULT_DEPOSIT_SETTINGS,
  type AllocationMode,
  type DepositSettings,
  type EventStatus,
  type NoShowPolicy,
} from '@fairdrop/shared';
import { isValidMecAmount, normalizeMec, parseMec } from './mec-amount.js';

/** Default reveal deadline for lottery modes: regClosesAt + 24 h (SPEC §1). */
export const DEFAULT_REVEAL_DELAY_MS = 24 * 3600_000;
export const MIN_QR_ROTATION_SEC = 5;
export const MAX_QR_ROTATION_SEC = 600;

export interface TicketTypeInput {
  name: string;
  price: string;
  totalQuantity: number;
  maxPerUser: number;
  fastPassQuota: number;
  lotteryQuota: number;
}

/** EventRecord carries DepositSettings as top-level fields (SPEC §7: GET /api/events/:id). */
export interface EventRecord extends DepositSettings {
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
  depositAmountMec?: string;
  organizerBondMec?: string;
  revealDeadline?: string;
  noShowPolicy?: NoShowPolicy;
  resalePriceCap?: boolean;
  qrRotationSec?: number;
}

const DEPOSIT_SETTING_KEYS = [
  'depositAmountMec',
  'organizerBondMec',
  'revealDeadline',
  'noShowPolicy',
  'resalePriceCap',
  'qrRotationSec',
] as const;

/** Picks the DepositSettings of an event record. */
export function depositSettingsOf(ev: DepositSettings): DepositSettings {
  const out: DepositSettings = {
    depositAmountMec: ev.depositAmountMec,
    organizerBondMec: ev.organizerBondMec,
    noShowPolicy: ev.noShowPolicy,
    resalePriceCap: ev.resalePriceCap,
    qrRotationSec: ev.qrRotationSec,
  };
  if (ev.revealDeadline) out.revealDeadline = ev.revealDeadline;
  return out;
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

  /**
   * Validates and normalizes deposit settings (SPEC §1). revealDeadline only applies to lottery modes and
   * defaults to regClosesAt + 24 h; amounts are normalized decimal MEC strings so the hash is stable.
   */
  private resolveDepositSettings(input: {
    allocationMode: AllocationMode;
    regClosesAt?: string;
    depositAmountMec?: string;
    organizerBondMec?: string;
    revealDeadline?: string;
    noShowPolicy?: NoShowPolicy;
    resalePriceCap?: boolean;
    qrRotationSec?: number;
  }): DepositSettings {
    const amount = (label: string, v: string | undefined, def: string) => {
      const raw = (v ?? def).trim();
      if (!isValidMecAmount(raw)) {
        throw new EventServiceError(400, 'INVALID_DEPOSIT_SETTINGS', `${label} must be a decimal MEC amount (e.g. "50" or "12.5")`);
      }
      return normalizeMec(raw);
    };
    const qrRotationSec = input.qrRotationSec ?? DEFAULT_DEPOSIT_SETTINGS.qrRotationSec;
    if (!Number.isInteger(qrRotationSec) || qrRotationSec < MIN_QR_ROTATION_SEC || qrRotationSec > MAX_QR_ROTATION_SEC) {
      throw new EventServiceError(
        400,
        'INVALID_DEPOSIT_SETTINGS',
        `qrRotationSec must be an integer between ${MIN_QR_ROTATION_SEC} and ${MAX_QR_ROTATION_SEC}`
      );
    }
    const settings: DepositSettings = {
      depositAmountMec: amount('depositAmountMec', input.depositAmountMec, DEFAULT_DEPOSIT_SETTINGS.depositAmountMec),
      organizerBondMec: amount('organizerBondMec', input.organizerBondMec, DEFAULT_DEPOSIT_SETTINGS.organizerBondMec),
      noShowPolicy: input.noShowPolicy ?? DEFAULT_DEPOSIT_SETTINGS.noShowPolicy,
      resalePriceCap: input.resalePriceCap ?? DEFAULT_DEPOSIT_SETTINGS.resalePriceCap,
      qrRotationSec,
    };
    if (input.allocationMode !== 'FASTPASS') {
      let deadlineMs: number | undefined;
      if (input.revealDeadline) {
        deadlineMs = new Date(input.revealDeadline).getTime();
        if (Number.isNaN(deadlineMs)) {
          throw new EventServiceError(400, 'INVALID_SCHEDULE', 'revealDeadline is not a valid date');
        }
        if (input.regClosesAt && deadlineMs <= new Date(input.regClosesAt).getTime()) {
          throw new EventServiceError(400, 'INVALID_SCHEDULE', 'revealDeadline must be after regClosesAt');
        }
      } else if (input.regClosesAt) {
        deadlineMs = new Date(input.regClosesAt).getTime() + DEFAULT_REVEAL_DELAY_MS;
      }
      if (deadlineMs !== undefined && !Number.isNaN(deadlineMs)) {
        settings.revealDeadline = new Date(deadlineMs).toISOString();
      }
      // Without a deadline the bond is never locked and cancel-missing-reveal can never fire, so
      // deposits locked at registration could stay locked forever if the organizer never reveals.
      const hasMoney = parseMec(settings.depositAmountMec) > 0n || parseMec(settings.organizerBondMec) > 0n;
      if (hasMoney && !settings.revealDeadline) {
        throw new EventServiceError(
          400,
          'REVEAL_DEADLINE_REQUIRED',
          'Lottery events with a deposit or organizer bond need revealDeadline (or regClosesAt, which defaults it to +24 h)'
        );
      }
    }
    return settings;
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
      deposit: depositSettingsOf(ev),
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
      ...this.resolveDepositSettings(input),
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
      patch.requireMeId !== undefined ||
      DEPOSIT_SETTING_KEYS.some((k) => patch[k] !== undefined);

    if (touchesAllocation && !canEditAllocationRules(existing.status)) {
      throw new EventServiceError(
        409,
        'ALLOCATION_RULES_LOCKED',
        `Cannot modify allocation rules when event status is ${existing.status}`
      );
    }

    const mergedBase = {
      ...existing,
      ...patch,
      ticketTypes: patch.ticketTypes
        ? patch.ticketTypes.map((t) => ({ ...t, id: crypto.randomUUID() }))
        : existing.ticketTypes,
    };
    // Re-derive the default reveal deadline only when it was not set explicitly in this patch and
    // the schedule or mode changed; otherwise keep the stored value.
    const scheduleChanged = patch.regClosesAt !== undefined || patch.allocationMode !== undefined;
    const merged: Omit<EventRecord, 'settingsHash'> = {
      ...mergedBase,
      revealDeadline: undefined,
      ...this.resolveDepositSettings({
        ...mergedBase,
        revealDeadline:
          patch.revealDeadline ?? (scheduleChanged ? undefined : existing.revealDeadline),
      }),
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
