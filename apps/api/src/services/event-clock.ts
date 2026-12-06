/**
 * Per-event simulated clock for the demo-only time travel endpoint (SPEC §7, ME_ID_MODE=demo).
 * Only deposit/bond deadlines (revealDeadline, event end, lottery qualification windows) read this
 * clock; sessions, QR rotation and payment windows keep using the real time.
 */
export class EventClock {
  private offsets = new Map<string, number>();

  constructor(private readonly realNow: () => Date = () => new Date()) {}

  offsetMs(eventId: string): number {
    return this.offsets.get(eventId) ?? 0;
  }

  nowMs(eventId: string): number {
    return this.realNow().getTime() + this.offsetMs(eventId);
  }

  /** Moves the event's clock forward so that "now" is at least `targetMs`. Never moves backwards. */
  advanceTo(eventId: string, targetMs: number): number {
    const needed = targetMs - this.realNow().getTime();
    const next = Math.max(this.offsetMs(eventId), needed);
    if (next > 0) this.offsets.set(eventId, next);
    return this.offsetMs(eventId);
  }

  /** ISO "now" for display, only when the event's clock was moved. */
  simulatedNowIso(eventId: string): string | undefined {
    return this.offsetMs(eventId) > 0 ? new Date(this.nowMs(eventId)).toISOString() : undefined;
  }
}
