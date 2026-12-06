import type { MyDepositsResponse } from '@fairdrop/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import type { AuthStore } from '../lib/auth-store.js';
import { PUBLIC_SETTLEMENT_DELAY_MS, type DepositFlows } from '../services/deposit-flows.js';
import type { DepositService } from '../services/deposits.js';
import type { EventClock } from '../services/event-clock.js';
import type { EventService } from '../services/events.js';
import { SESSION_COOKIE_NAME, hashSessionToken } from './auth.js';

const timeTravelSchema = z.object({
  eventId: z.string().min(1),
  to: z.enum(['AFTER_REVEAL_DEADLINE', 'AFTER_EVENT']),
});

/** Deposit / bond endpoints (docs/SPEC_DEPOSIT_BOND.md §4, §7). */
export function registerDepositRoutes(
  app: FastifyInstance,
  deps: {
    depositService: DepositService;
    depositFlows: DepositFlows;
    eventService: EventService;
    eventClock: EventClock;
    authStore: AuthStore;
    config: ApiConfig;
    now?: () => Date;
  }
): void {
  const getNow = deps.now ?? (() => new Date());

  async function requireSession(request: any, reply: any) {
    const rawCookie = request.cookies?.[SESSION_COOKIE_NAME];
    if (!rawCookie) {
      reply.code(401).send({ error: 'UNAUTHORIZED', message: '請先連接錢包登入' });
      return null;
    }
    const session = await deps.authStore.findSessionByTokenHash(
      hashSessionToken(rawCookie, deps.config.SESSION_SECRET),
      getNow()
    );
    if (!session) {
      reply.code(401).send({ error: 'SESSION_EXPIRED', message: '登入已逾期，請重新登入' });
      return null;
    }
    return session;
  }

  app.get('/api/events/:id/deposits/summary', async (request, reply) => {
    const { id } = request.params as { id: string };
    const summary = deps.depositFlows.summary(id);
    if (!summary) return reply.code(404).send({ error: 'EVENT_NOT_FOUND', message: '找不到此活動' });
    return summary;
  });

  app.get('/api/me/deposits', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const body: MyDepositsResponse = {
      demoBalanceMec: deps.depositService.balanceOf(session.userId),
      isDemoMoney: deps.depositService.isDemoMoney,
      deposits: deps.depositService.listByUser(session.userId).map((d) => ({
        ...d,
        eventTitle: deps.depositFlows.findEvent(d.eventId)?.title,
      })),
    };
    return body;
  });

  // SPEC §4: organizer after the event date; anyone 24 h after it.
  app.post('/api/events/:id/settle-no-shows', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id } = request.params as { id: string };
    const res = deps.depositFlows.settleNoShows(id, session.userId);
    if (res.statusCode === 200) {
      await deps.authStore.writeAuditLog({
        actorId: session.userId,
        actorRole: session.role,
        action: 'NO_SHOWS_SETTLED',
        targetType: 'EVENT',
        targetId: id,
        summaryJson: JSON.stringify(res.body),
      });
    }
    return reply.code(res.statusCode).send(res.body);
  });

  // Demo only (ME_ID_MODE=demo): jump an event's deadline clock forward to show missing-reveal and
  // no-show settlement live. Hidden (404) in real mode; only the event's organizer may use it.
  app.post('/api/demo/time-travel', async (request, reply) => {
    if (deps.config.ME_ID_MODE !== 'demo') {
      return reply.code(404).send({ error: 'NOT_FOUND' });
    }
    const session = await requireSession(request, reply);
    if (!session) return;
    const parsed = timeTravelSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_REQUEST', message: 'to 必須是 AFTER_REVEAL_DEADLINE 或 AFTER_EVENT' });
    }
    const ev = deps.depositFlows.findEvent(parsed.data.eventId);
    if (!ev) return reply.code(404).send({ error: 'EVENT_NOT_FOUND', message: '找不到此活動' });
    if (ev.organizerId !== session.userId) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: '僅限此活動的主辦方使用時間快轉' });
    }
    let targetMs: number;
    if (parsed.data.to === 'AFTER_REVEAL_DEADLINE') {
      if (!ev.revealDeadline) {
        return reply.code(409).send({ error: 'NO_REVEAL_DEADLINE', message: '此活動沒有開獎期限（非抽籤模式）' });
      }
      targetMs = new Date(ev.revealDeadline).getTime() + 60_000;
    } else {
      // Past the public settlement window so both the organizer and anyone else can settle.
      targetMs = new Date(ev.eventDate).getTime() + PUBLIC_SETTLEMENT_DELAY_MS + 60_000;
    }
    const offsetMs = deps.eventClock.advanceTo(ev.id, targetMs);
    await deps.authStore.writeAuditLog({
      actorId: session.userId,
      actorRole: session.role,
      action: 'DEMO_TIME_TRAVEL',
      targetType: 'EVENT',
      targetId: ev.id,
      summaryJson: JSON.stringify({ to: parsed.data.to, offsetMs }),
    });
    return reply.send({
      eventId: ev.id,
      to: parsed.data.to,
      offsetMs,
      simulatedNowIso: new Date(deps.eventClock.nowMs(ev.id)).toISOString(),
      isDemo: true,
    });
  });
}
