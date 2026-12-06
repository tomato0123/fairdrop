import crypto from 'node:crypto';
import type { QuotaReleaseReason, SeatStatus } from '@fairdrop/shared';
import type { EventRecord } from './events.js';

export const VENUE_DEMO_DISCLAIMER =
  'Demo 模擬場館配置：本座位圖僅供搶票選區／選位、限時保留與釋出遞補功能展示，非場館官方實際工程座位圖。' as const;

export interface VenueSeat {
  seatId: string;
  ticketTypeId: string;
  zoneCode: string;
  zoneName: string;
  price: string;
  rowLabel: string;
  colNumber: number;
  status: SeatStatus;
  reservedByUserId?: string;
  reservedOrderId?: string;
  reservedUntilMs?: number;
}

export interface QuotaReleaseLogRecord {
  id: string;
  eventId: string;
  seatIds: string[];
  zoneName?: string;
  poolType: 'FASTPASS' | 'LOTTERY';
  reason: QuotaReleaseReason;
  releasedAtIso: string;
  previousOrderId?: string;
  releasedParticipantRef?: string;
  promotedParticipantRef?: string;
}

class AsyncMutex {
  private queue: Promise<void> = Promise.resolve();
  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((res) => {
      release = res;
    });
    const prev = this.queue;
    this.queue = prev.then(() => next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export class VenueSeatError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

function maskRef(val?: string): string | undefined {
  if (!val) return undefined;
  if (val.length <= 12) return val;
  return `${val.slice(0, 8)}...${val.slice(-4)}`;
}

export class VenueSeatService {
  private readonly mutex = new AsyncMutex();
  private eventSeats = new Map<string, Map<string, VenueSeat>>();
  private releaseLogs = new Map<string, QuotaReleaseLogRecord[]>();

  ensureVenueInitialized(ev: EventRecord): void {
    if (this.eventSeats.has(ev.id)) return;

    const seatMap = new Map<string, VenueSeat>();
    const zoneLetters = ['A', 'B', 'C', 'D', 'E', 'F'];

    ev.ticketTypes.forEach((tt, zIdx) => {
      const zoneCode = zoneLetters[zIdx] ?? `Z${zIdx + 1}`;
      // Cap visual interactive grid per zone at 60 seats for clean UI responsiveness while matching exact small/demo capacities
      const count = Math.min(tt.totalQuantity, 60);
      const colsPerRow = count <= 10 ? 5 : 10;

      for (let i = 0; i < count; i++) {
        const num = String(i + 1).padStart(2, '0');
        const seatId = `${zoneCode}-${num}`;
        const rowIdx = Math.floor(i / colsPerRow);
        const rowLabel = `${zoneCode}${rowIdx + 1}`;
        const colNumber = (i % colsPerRow) + 1;

        seatMap.set(seatId, {
          seatId,
          ticketTypeId: tt.id,
          zoneCode,
          zoneName: tt.name,
          price: tt.price,
          rowLabel,
          colNumber,
          status: 'AVAILABLE',
        });
      }
    });

    this.eventSeats.set(ev.id, seatMap);
  }

  getVenueSnapshot(ev: EventRecord, viewerUserId?: string) {
    this.ensureVenueInitialized(ev);
    const seatMap = this.eventSeats.get(ev.id)!;
    const allSeats = [...seatMap.values()];

    const zones = ev.ticketTypes.map((tt, idx) => {
      const zoneSeats = allSeats.filter((s) => s.ticketTypeId === tt.id);
      const availableCount = zoneSeats.filter((s) => s.status === 'AVAILABLE').length;
      const reservedCount = zoneSeats.filter((s) => s.status === 'RESERVED').length;
      const soldCount = zoneSeats.filter((s) => s.status === 'SOLD').length;
      return {
        ticketTypeId: tt.id,
        zoneCode: zoneSeats[0]?.zoneCode ?? String.fromCharCode(65 + idx),
        zoneName: tt.name,
        price: tt.price,
        maxPerUser: tt.maxPerUser,
        totalSeats: zoneSeats.length,
        availableCount,
        reservedCount,
        soldCount,
      };
    });

    const seats = allSeats.map((s) => ({
      seatId: s.seatId,
      ticketTypeId: s.ticketTypeId,
      zoneCode: s.zoneCode,
      zoneName: s.zoneName,
      price: s.price,
      rowLabel: s.rowLabel,
      colNumber: s.colNumber,
      status: s.status,
      isMine: Boolean(viewerUserId && s.reservedByUserId === viewerUserId),
      reservedUntilMs: s.status === 'RESERVED' ? s.reservedUntilMs : undefined,
    }));

    const logs = (this.releaseLogs.get(ev.id) ?? []).slice(0, 20);

    return {
      eventId: ev.id,
      venueName: ev.venue,
      disclaimer: VENUE_DEMO_DISCLAIMER,
      zones,
      seats,
      releaseLogs: logs,
    };
  }

  /** Ticket type (zone) of a seat, without reserving it; undefined for unknown seats. */
  peekSeatTicketTypeId(ev: EventRecord, seatId: string): string | undefined {
    this.ensureVenueInitialized(ev);
    return this.eventSeats.get(ev.id)?.get(seatId.trim().toUpperCase())?.ticketTypeId;
  }

  async reserveSeats(params: {
    ev: EventRecord;
    userId: string;
    orderId: string;
    seatIds: string[];
    expiresAtMs: number;
  }): Promise<VenueSeat[]> {
    return this.mutex.runExclusive(async () => {
      this.ensureVenueInitialized(params.ev);
      const seatMap = this.eventSeats.get(params.ev.id)!;

      const uniqueIds = [...new Set(params.seatIds.map((s) => s.trim().toUpperCase()))];
      if (uniqueIds.length === 0 || uniqueIds.length !== params.seatIds.length) {
        throw new VenueSeatError(400, 'INVALID_SEAT_SELECTION', 'Duplicate or empty seat selection');
      }

      const targets: VenueSeat[] = [];
      for (const id of uniqueIds) {
        const seat = seatMap.get(id);
        if (!seat) {
          throw new VenueSeatError(404, 'SEAT_NOT_FOUND', `Seat ${id} does not exist`);
        }
        if (seat.status !== 'AVAILABLE') {
          throw new VenueSeatError(
            409,
            'SEAT_NOT_AVAILABLE',
            `座位 ${id} 目前狀態為 ${seat.status}，已被其他參與者鎖定或售出`
          );
        }
        targets.push(seat);
      }

      const firstType = targets[0].ticketTypeId;
      if (targets.some((t) => t.ticketTypeId !== firstType)) {
        throw new VenueSeatError(
          400,
          'MIXED_TICKET_ZONES',
          '同一筆訂單請選擇相同票區的座位'
        );
      }

      const tt = params.ev.ticketTypes.find((t) => t.id === firstType);
      if (tt && targets.length > tt.maxPerUser) {
        throw new VenueSeatError(
          400,
          'EXCEEDS_MAX_PER_USER',
          `超過每人每區上限（最多 ${tt.maxPerUser} 席）`
        );
      }

      for (const seat of targets) {
        seat.status = 'RESERVED';
        seat.reservedByUserId = params.userId;
        seat.reservedOrderId = params.orderId;
        seat.reservedUntilMs = params.expiresAtMs;
      }

      return targets.map((t) => ({ ...t }));
    });
  }

  async rebindOrderId(
    eventId: string,
    tempOrderId: string,
    realOrderId: string,
    expiresAtMs: number
  ): Promise<void> {
    return this.mutex.runExclusive(async () => {
      const seatMap = this.eventSeats.get(eventId);
      if (!seatMap) return;
      for (const seat of seatMap.values()) {
        if (seat.reservedOrderId === tempOrderId) {
          seat.reservedOrderId = realOrderId;
          seat.reservedUntilMs = expiresAtMs;
        }
      }
    });
  }

  async confirmOrderSeatsSold(eventId: string, orderId: string): Promise<string[]> {
    return this.mutex.runExclusive(async () => {
      const seatMap = this.eventSeats.get(eventId);
      if (!seatMap) return [];
      const soldIds: string[] = [];
      for (const seat of seatMap.values()) {
        if (seat.reservedOrderId === orderId) {
          seat.status = 'SOLD';
          seat.reservedUntilMs = undefined;
          soldIds.push(seat.seatId);
        }
      }
      return soldIds;
    });
  }

  async releaseOrderSeats(params: {
    eventId: string;
    orderId: string;
    reason: QuotaReleaseReason;
    poolType?: 'FASTPASS' | 'LOTTERY';
    releasedParticipantKey?: string;
    promotedParticipantKey?: string;
    nowIso?: string;
  }): Promise<QuotaReleaseLogRecord | null> {
    return this.mutex.runExclusive(async () => {
      const seatMap = this.eventSeats.get(params.eventId);
      const releasedSeatIds: string[] = [];
      let zoneName: string | undefined;

      if (seatMap) {
        for (const seat of seatMap.values()) {
          if (seat.reservedOrderId === params.orderId) {
            zoneName = seat.zoneName;
            seat.status = 'AVAILABLE';
            seat.reservedByUserId = undefined;
            seat.reservedOrderId = undefined;
            seat.reservedUntilMs = undefined;
            releasedSeatIds.push(seat.seatId);
          }
        }
      }

      const log: QuotaReleaseLogRecord = {
        id: crypto.randomUUID(),
        eventId: params.eventId,
        seatIds: releasedSeatIds,
        zoneName,
        poolType: params.poolType ?? 'FASTPASS',
        reason: params.reason,
        releasedAtIso: params.nowIso ?? new Date().toISOString(),
        previousOrderId: maskRef(params.orderId),
        releasedParticipantRef: maskRef(params.releasedParticipantKey),
        promotedParticipantRef: maskRef(params.promotedParticipantKey),
      };

      this.prependLog(params.eventId, log);
      return log;
    });
  }

  /** Release seats whose hold deadline has passed (safety net for holds with no live order). */
  async releaseExpiredHolds(eventId: string, nowMs: number): Promise<QuotaReleaseLogRecord[]> {
    return this.mutex.runExclusive(async () => {
      const seatMap = this.eventSeats.get(eventId);
      if (!seatMap) return [];
      const byOrder = new Map<string, VenueSeat[]>();
      for (const seat of seatMap.values()) {
        if (
          seat.status === 'RESERVED' &&
          seat.reservedUntilMs !== undefined &&
          seat.reservedUntilMs < nowMs
        ) {
          const key = seat.reservedOrderId ?? 'unknown';
          const arr = byOrder.get(key) ?? [];
          arr.push(seat);
          byOrder.set(key, arr);
        }
      }
      const logs: QuotaReleaseLogRecord[] = [];
      for (const [orderId, seats] of byOrder) {
        const zoneName = seats[0]?.zoneName;
        const seatIds = seats.map((s) => s.seatId);
        for (const seat of seats) {
          seat.status = 'AVAILABLE';
          seat.reservedByUserId = undefined;
          seat.reservedOrderId = undefined;
          seat.reservedUntilMs = undefined;
        }
        const log: QuotaReleaseLogRecord = {
          id: crypto.randomUUID(),
          eventId,
          seatIds,
          zoneName,
          poolType: 'FASTPASS',
          reason: 'PAYMENT_TIMEOUT',
          releasedAtIso: new Date(nowMs).toISOString(),
          previousOrderId: maskRef(orderId),
        };
        this.prependLog(eventId, log);
        logs.push(log);
      }
      return logs;
    });
  }

  recordQueueReleaseLog(params: {
    eventId: string;
    reason: QuotaReleaseReason;
    poolType?: 'FASTPASS' | 'LOTTERY';
    releasedParticipantKey?: string;
    promotedParticipantKey?: string;
    nowIso?: string;
  }): QuotaReleaseLogRecord {
    const log: QuotaReleaseLogRecord = {
      id: crypto.randomUUID(),
      eventId: params.eventId,
      seatIds: [],
      poolType: params.poolType ?? 'FASTPASS',
      reason: params.reason,
      releasedAtIso: params.nowIso ?? new Date().toISOString(),
      releasedParticipantRef: maskRef(params.releasedParticipantKey),
      promotedParticipantRef: maskRef(params.promotedParticipantKey),
    };
    this.prependLog(params.eventId, log);
    return log;
  }

  private prependLog(eventId: string, rec: QuotaReleaseLogRecord): void {
    const arr = this.releaseLogs.get(eventId) ?? [];
    arr.unshift(rec);
    this.releaseLogs.set(eventId, arr.slice(0, 50));
  }
}
