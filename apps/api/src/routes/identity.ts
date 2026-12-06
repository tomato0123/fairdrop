import { MeIdAdapterError, type MeSdkIdentityAdapter } from '@fairdrop/me-sdk-adapter';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import { type AuthStore } from '../lib/auth-store.js';
import type { ParticipantIdentityService } from '../services/participant-identity.js';
import { SESSION_COOKIE_NAME, hashSessionToken } from './auth.js';

const verifyMeIdSchema = z.object({
  address: z.string().min(6),
  addressType: z.enum(['eth', 'cosmos']).default('eth'),
});

export function registerIdentityRoutes(
  app: FastifyInstance,
  deps: {
    store: AuthStore;
    config: ApiConfig;
    adapter: MeSdkIdentityAdapter;
    identity?: ParticipantIdentityService;
    now?: () => Date;
  }
): void {
  const getNow = deps.now ?? (() => new Date());

  async function sessionOf(request: any) {
    const rawCookie = request.cookies?.[SESSION_COOKIE_NAME];
    if (!rawCookie) return null;
    return deps.store.findSessionByTokenHash(hashSessionToken(rawCookie, deps.config.SESSION_SECRET), getNow());
  }

  app.post('/api/identity/me-id/verify', async (request, reply) => {
    const parsed = verifyMeIdSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_REQUEST', details: parsed.error.flatten() });
    }

    try {
      const result = await deps.adapter.verifyByAddressOrSubAccount(parsed.data);
      // Bind the ME ID to the signed-in user only when the verified wallet is the session's own wallet.
      const session = await sessionOf(request);
      let boundToSession = false;
      if (session && deps.identity && session.address.toLowerCase() === parsed.data.address.toLowerCase()) {
        await deps.identity.recordVerified(session.userId, result, getNow());
        boundToSession = true;
      }
      return reply.send({
        boundToSession,
        eligible: result.eligible,
        isDemo: result.isDemo,
        source: result.source,
        didReferenceHash: result.didReferenceHash,
        verificationStatus: result.verificationStatus,
        kycLevel: result.kycLevel,
      });
    } catch (err) {
      if (err instanceof MeIdAdapterError) {
        const statusCode =
          err.code === 'INVALID_ADDRESS'
            ? 400
            : err.code === 'NOT_BOUND' || err.code === 'INACTIVE' || err.code === 'INSUFFICIENT_KYC'
              ? 403
              : 503;
        return reply.code(statusCode).send({
          eligible: false,
          error: err.code,
          message: err.message,
        });
      }
      return reply.code(500).send({ error: 'INTERNAL_ERROR' });
    }
  });

  app.get('/api/identity/status', async (request, reply) => {
    const rawCookie = request.cookies?.[SESSION_COOKIE_NAME];
    if (!rawCookie) {
      return reply.code(401).send({ error: 'UNAUTHORIZED', message: 'Not signed in' });
    }
    const tokenHash = hashSessionToken(rawCookie, deps.config.SESSION_SECRET);
    const session = await deps.store.findSessionByTokenHash(tokenHash, getNow());
    if (!session) {
      return reply.code(401).send({ error: 'SESSION_EXPIRED' });
    }

    try {
      const result = await deps.adapter.verifyByAddressOrSubAccount({
        address: session.address,
        addressType: 'eth',
      });
      await deps.identity?.recordVerified(session.userId, result, getNow());
      return reply.send({
        address: session.address,
        eligible: result.eligible,
        isDemo: result.isDemo,
        source: result.source,
        verificationStatus: result.verificationStatus,
        kycLevel: result.kycLevel,
      });
    } catch (err) {
      if (err instanceof MeIdAdapterError) {
        return reply.send({
          address: session.address,
          eligible: false,
          error: err.code,
          message: err.message,
        });
      }
      throw err;
    }
  });
}
