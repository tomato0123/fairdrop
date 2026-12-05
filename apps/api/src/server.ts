import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import {
  FastPassServiceV2,
  InMemoryAllocationRepository,
} from '@fairdrop/allocation';
import { MeSdkIdentityAdapter } from '@fairdrop/me-sdk-adapter';
import { TicketingServiceV2 } from '@fairdrop/ticketing';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { loadApiConfig, type ApiConfig } from './config.js';
import { InMemoryAuthStore, type AuthStore } from './lib/auth-store.js';
import { redactObject } from './lib/logger.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerBlockchainRoutes } from './routes/blockchain.js';
import { registerEventRoutes } from './routes/events.js';
import { registerFastPassRoutes } from './routes/fastpass.js';
import { registerIdentityRoutes } from './routes/identity.js';
import { registerLotteryRoutes, type LotteryRunMemory } from './routes/lottery.js';
import { registerNotificationAndAdminRoutes } from './routes/notifications-admin.js';
import { registerTicketingRoutes } from './routes/ticketing.js';
import { seedDemoEvents } from './seed-demo.js';
import { BlockchainOutboxService, type ChainBroadcaster } from './services/chain.js';
import { EventService } from './services/events.js';
import { createExpirySweeper } from './services/expiry-sweeper.js';
import { NotificationService } from './services/notifications.js';
import { VenueSeatService } from './services/venue-seats.js';

export interface ServerDeps {
  config?: ApiConfig;
  authStore?: AuthStore;
  identityAdapter?: MeSdkIdentityAdapter;
  eventService?: EventService;
  allocationRepo?: InMemoryAllocationRepository;
  fastPassService?: FastPassServiceV2;
  ticketingService?: TicketingServiceV2;
  venueSeatService?: VenueSeatService;
  outbox?: BlockchainOutboxService;
  lotteryRuns?: Map<string, LotteryRunMemory>;
  notifications?: NotificationService;
  now?: () => Date;
}

const noopBroadcaster: ChainBroadcaster = {
  submit: async () => {
    throw new Error('Testnet MEC not funded yet (Gate C BLOCKED)');
  },
  checkReceipt: async () => ({ state: 'PENDING' }),
};

export async function buildServer(deps: ServerDeps = {}): Promise<FastifyInstance> {
  const config = deps.config ?? loadApiConfig();
  const authStore = deps.authStore ?? new InMemoryAuthStore();
  const eventService = deps.eventService ?? new EventService();
  const allocationRepo = deps.allocationRepo ?? new InMemoryAllocationRepository();
  const fastPassService =
    deps.fastPassService ?? new FastPassServiceV2(allocationRepo, config.QUEUE_HMAC_SECRET);
  const ticketingService =
    deps.ticketingService ?? new TicketingServiceV2(config.QR_HMAC_SECRET, config.SESSION_SECRET);
  const venueSeatService = deps.venueSeatService ?? new VenueSeatService();
  const outbox = deps.outbox ?? new BlockchainOutboxService(noopBroadcaster);
  const lotteryRuns = deps.lotteryRuns ?? new Map<string, LotteryRunMemory>();
  const notifications = deps.notifications ?? new NotificationService();
  const expirySweeper = createExpirySweeper({
    eventService,
    allocationRepo,
    fastPassService,
    ticketingService,
    venueSeatService,
    notifications,
  });

  const identityAdapter =
    deps.identityAdapter ??
    new MeSdkIdentityAdapter({
      network: config.ME_NETWORK,
      expectedHubChainId: config.ME_HUB_CHAIN_ID,
      evmRpcUrl: config.ME_EVM_RPC_URL,
      evmChainId: config.ME_EVM_CHAIN_ID,
      mode: config.ME_ID_MODE,
      participantHmacSecret: config.PARTICIPANT_HMAC_SECRET,
      participantKeyVersion: config.PARTICIPANT_KEY_VERSION,
    });

  const app = Fastify({
    logger:
      config.NODE_ENV === 'test'
        ? false
        : {
            serializers: {
              req(req) {
                return redactObject({ method: req.method, url: req.url }) as Record<
                  string,
                  unknown
                >;
              },
            },
          },
  });

  await app.register(cookie);
  await app.register(cors, {
    origin: config.WEB_ORIGIN,
    credentials: true,
  });
  await app.register(rateLimit, {
    max: 120,
    timeWindow: '1 minute',
  });

  app.get('/api/health', async () => ({
    ok: true,
    network: config.ME_NETWORK,
    hubChainId: config.ME_HUB_CHAIN_ID,
    evmChainId: config.ME_EVM_CHAIN_ID,
  }));

  registerAuthRoutes(app, { store: authStore, config, now: deps.now });
  registerIdentityRoutes(app, {
    store: authStore,
    config,
    adapter: identityAdapter,
    now: deps.now,
  });
  registerEventRoutes(app, {
    eventService,
    ticketingService,
    authStore,
    config,
    now: deps.now,
  });
  registerFastPassRoutes(app, {
    fastPassService,
    allocationRepo,
    eventService,
    ticketingService,
    venueSeatService,
    expirySweeper,
    authStore,
    notifications,
    config,
    now: deps.now,
  });
  registerLotteryRoutes(app, {
    runs: lotteryRuns,
    eventService,
    notifications,
    authStore,
    config,
    now: deps.now,
  });
  registerTicketingRoutes(app, {
    ticketingService,
    fastPassService,
    venueSeatService,
    eventService,
    authStore,
    notifications,
    config,
    now: deps.now,
  });
  registerNotificationAndAdminRoutes(app, {
    notifications,
    authStore,
    eventService,
    config,
    now: deps.now,
  });
  registerBlockchainRoutes(app, { outbox, config });

  if (config.NODE_ENV !== 'test') {
    seedDemoEvents({ eventService, lotteryRuns });

    // PRD v2.1 §13.5: backend-run timeout jobs (payment deadline, qualification expiry, heartbeat grace)
    const sweepTimer = setInterval(() => {
      expirySweeper.sweepAll((deps.now ?? (() => new Date()))().getTime()).catch(() => {});
    }, 5_000);
    sweepTimer.unref();
    app.addHook('onClose', async () => clearInterval(sweepTimer));
  }

  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadApiConfig();
  const app = await buildServer({ config });
  await app.listen({ port: config.PORT, host: '0.0.0.0' });
}
