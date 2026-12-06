import type { TicketingServiceV2 } from '@fairdrop/ticketing';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import type { AuthStore } from '../lib/auth-store.js';
import { EventService, EventServiceError } from '../services/events.js';
import { SESSION_COOKIE_NAME, hashSessionToken } from './auth.js';

const ticketTypeSchema = z.object({
  name: z.string().min(1),
  price: z.string().min(1),
  totalQuantity: z.number().int().positive(),
  maxPerUser: z.number().int().positive(),
  fastPassQuota: z.number().int().min(0),
  lotteryQuota: z.number().int().min(0),
});

const createEventSchema = z.object({
  title: z.string().min(2),
  description: z.string().min(1),
  coverImage: z.string().optional(),
  venue: z.string().min(1),
  category: z.string().optional(),
  eventDate: z.string().min(4),
  allocationMode: z.enum(['FASTPASS', 'HYBRID', 'LUCKYDRAW']),
  requireMeId: z.boolean().optional(),
  paymentTtlSec: z.number().int().positive().optional(),
  regOpensAt: z.string().optional(),
  regClosesAt: z.string().optional(),
  salesOpensAt: z.string().optional(),
  salesClosesAt: z.string().optional(),
  allowTransfer: z.boolean().optional(),
  maxTransfers: z.number().int().min(0).optional(),
  timeoutPolicy: z.enum(['FASTPASS_WAITLIST', 'LOTTERY_POOL']).optional(),
  anchorOnChain: z.boolean().optional(),
  ticketTypes: z.array(ticketTypeSchema).min(1),
  // SPEC §1 DepositSettings (committed by settingsHash; amounts are decimal MEC strings)
  depositAmountMec: z.string().optional(),
  organizerBondMec: z.string().optional(),
  revealDeadline: z.string().optional(),
  noShowPolicy: z.enum(['TO_ATTENDEES', 'TO_ORGANIZER']).optional(),
  resalePriceCap: z.boolean().optional(),
  qrRotationSec: z.number().int().optional(),
});

export function registerEventRoutes(
  app: FastifyInstance,
  deps: {
    eventService: EventService;
    ticketingService?: TicketingServiceV2;
    authStore: AuthStore;
    config: ApiConfig;
    now?: () => Date;
  }
): void {
  const getNow = deps.now ?? (() => new Date());

  async function requireUser(request: any, reply: any) {
    const rawCookie = request.cookies?.[SESSION_COOKIE_NAME];
    if (!rawCookie) {
      reply.code(401).send({ error: 'UNAUTHORIZED' });
      return null;
    }
    const session = await deps.authStore.findSessionByTokenHash(
      hashSessionToken(rawCookie, deps.config.SESSION_SECRET),
      getNow()
    );
    if (!session) {
      reply.code(401).send({ error: 'SESSION_EXPIRED' });
      return null;
    }
    return session;
  }

  app.get('/api/events', async (request) => {
    const query = request.query as Record<string, string | undefined>;
    return deps.eventService.listEvents({
      status: query.status as any,
      allocationMode: query.allocationMode as any,
      category: query.category,
      search: query.search,
      page: query.page ? Number(query.page) : 1,
      limit: query.limit ? Number(query.limit) : 20,
    });
  });

  app.get('/api/events/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      return deps.eventService.getEvent(id);
    } catch (err) {
      if (err instanceof EventServiceError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/events', async (request, reply) => {
    const session = await requireUser(request, reply);
    if (!session) return;

    const parsed = createEventSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_REQUEST', details: parsed.error.flatten() });
    }

    try {
      const created = deps.eventService.createEvent({
        ...parsed.data,
        organizerId: session.userId,
      });
      await deps.authStore.writeAuditLog({
        actorId: session.userId,
        actorRole: session.role,
        action: 'EVENT_CREATED',
        targetType: 'EVENT',
        targetId: created.id,
        summaryJson: JSON.stringify({ allocationMode: created.allocationMode, settingsHash: created.settingsHash }),
      });
      return reply.code(201).send(created);
    } catch (err) {
      if (err instanceof EventServiceError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.put('/api/events/:id', async (request, reply) => {
    const session = await requireUser(request, reply);
    if (!session) return;
    const { id } = request.params as { id: string };

    const parsed = createEventSchema.partial().safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_REQUEST', details: parsed.error.flatten() });
    }

    try {
      return deps.eventService.updateEvent(id, session.userId, parsed.data);
    } catch (err) {
      if (err instanceof EventServiceError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/events/:id/publish', async (request, reply) => {
    const session = await requireUser(request, reply);
    if (!session) return;
    const { id } = request.params as { id: string };

    try {
      const published = deps.eventService.publishEvent(id, session.userId);
      await deps.authStore.writeAuditLog({
        actorId: session.userId,
        actorRole: session.role,
        action: 'EVENT_PUBLISHED',
        targetType: 'EVENT',
        targetId: published.id,
        summaryJson: JSON.stringify({ settingsHash: published.settingsHash }),
      });
      return published;
    } catch (err) {
      if (err instanceof EventServiceError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.post('/api/events/:id/status', async (request, reply) => {
    const session = await requireUser(request, reply);
    if (!session) return;
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { status?: string };
    if (!body.status) {
      return reply.code(400).send({ error: 'INVALID_REQUEST', message: 'Missing target status' });
    }
    try {
      const ev = deps.eventService.getEvent(id);
      if (ev.organizerId !== session.userId) {
        return reply.code(403).send({ error: 'FORBIDDEN', message: 'Only event organizer can transition status' });
      }
      const updated = deps.eventService.transitionStatus(id, body.status as any);
      await deps.authStore.writeAuditLog({
        actorId: session.userId,
        actorRole: session.role,
        action: 'EVENT_STATUS_CHANGED',
        targetType: 'EVENT',
        targetId: id,
        summaryJson: JSON.stringify({ from: ev.status, to: updated.status }),
      });
      return updated;
    } catch (err) {
      if (err instanceof EventServiceError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });

  app.get('/api/events/:id/statistics', async (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      const ev = deps.eventService.getEvent(id);
      const totalCapacity = ev.ticketTypes.reduce((sum, t) => sum + t.totalQuantity, 0);
      const ticketingStats = deps.ticketingService?.getEventTicketingStats(id) ?? {
        ordersTotal: 0,
        paidOrders: 0,
        pendingOrders: 0,
        refundedOrders: 0,
        ticketsIssued: 0,
        validTickets: 0,
        usedTickets: 0,
        revokedTickets: 0,
      };
      return {
        eventId: ev.id,
        status: ev.status,
        allocationMode: ev.allocationMode,
        totalCapacity,
        settingsHash: ev.settingsHash,
        ...ticketingStats,
      };
    } catch (err) {
      if (err instanceof EventServiceError) {
        return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      }
      throw err;
    }
  });
}
