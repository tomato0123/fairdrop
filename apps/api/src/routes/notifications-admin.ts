import type { FastifyInstance } from 'fastify';
import type { ApiConfig } from '../config.js';
import type { AuthStore } from '../lib/auth-store.js';
import type { EventService } from '../services/events.js';
import type { NotificationService } from '../services/notifications.js';
import { SESSION_COOKIE_NAME, hashSessionToken } from './auth.js';

export function registerNotificationAndAdminRoutes(
  app: FastifyInstance,
  deps: {
    notifications: NotificationService;
    authStore: AuthStore;
    eventService: EventService;
    config: ApiConfig;
    now?: () => Date;
  }
): void {
  const getNow = deps.now ?? (() => new Date());

  async function requireSession(request: any, reply: any) {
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

  app.get('/api/notifications', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const items = deps.notifications.listByUser(session.userId);
    return {
      items,
      unreadCount: items.filter((i) => !i.isRead).length,
    };
  });

  app.post('/api/notifications/:id/read', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const { id } = request.params as { id: string };
    return { ok: deps.notifications.markRead(id, session.userId) };
  });

  app.post('/api/notifications/read-all', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    return { marked: deps.notifications.markAllRead(session.userId) };
  });

  // Which back-office areas the current user may open (drives navbar visibility; the API enforces it separately).
  app.get('/api/me/capabilities', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const ownsAnyEvent = deps.eventService
      .listEvents({ limit: 500 })
      .items.some((e) => e.organizerId === session.userId);
    return { organizer: ownsAnyEvent, admin: session.role === 'ADMIN' || ownsAnyEvent };
  });

  app.get('/api/admin/overview', async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) return;
    const ownsAnyEvent = deps.eventService
      .listEvents({ limit: 500 })
      .items.some((e) => e.organizerId === session.userId);
    if (session.role !== 'ADMIN' && !ownsAnyEvent) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: '僅限主辦方或管理員查看' });
    }
    const events = deps.eventService.listEvents({ limit: 50 }).items;
    const auditLogs = (await deps.authStore.listAuditLogs?.(30)) ?? [];
    const gateCDeployed = Boolean(
      deps.config.ME_PROOF_REGISTRY_ADDRESS && deps.config.ME_TICKET721_ADDRESS
    );
    return {
      meIdMode: deps.config.ME_ID_MODE,
      attesterKeyId: deps.config.ATTESTER_KEY_ID,
      attesterConfigured: Boolean(deps.config.ATTESTER_PRIVATE_KEY),
      hubChainId: deps.config.ME_HUB_CHAIN_ID,
      evmChainId: deps.config.ME_EVM_CHAIN_ID,
      gateCDeployed,
      registryContractAddress: deps.config.ME_PROOF_REGISTRY_ADDRESS,
      ticket721ContractAddress: deps.config.ME_TICKET721_ADDRESS,
      eventCount: events.length,
      auditLogs,
    };
  });
}
