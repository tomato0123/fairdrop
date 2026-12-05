import crypto from 'node:crypto';
import { getAddress, verifyMessage } from 'ethers';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ApiConfig } from '../config.js';
import type { AuthStore } from '../lib/auth-store.js';

export const SESSION_COOKIE_NAME = 'fairdrop_session';

const nonceRequestSchema = z.object({
  address: z.string().min(10),
});

const verifyRequestSchema = z.object({
  address: z.string().min(10),
  nonce: z.string().min(16),
  signature: z.string().min(20),
  meAddress: z.string().optional(),
  addressType: z.enum(['eth', 'cosmos']).default('eth'),
});

export function buildSignInMessage(address: string, nonce: string, chainId: number): string {
  return [
    'FairDrop wants you to sign in with your Meta Earth ETH-derived wallet.',
    `Address: ${getAddress(address)}`,
    `Chain ID: ${chainId}`,
    `Nonce: ${nonce}`,
  ].join('\n');
}

export function hashSessionToken(rawToken: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(rawToken).digest('hex');
}

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: { store: AuthStore; config: ApiConfig; now?: () => Date }
): void {
  const getNow = deps.now ?? (() => new Date());

  app.post('/api/auth/nonce', async (request, reply) => {
    const parsed = nonceRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_REQUEST', details: parsed.error.flatten() });
    }

    let normalizedAddress: string;
    try {
      normalizedAddress = getAddress(parsed.data.address);
    } catch {
      return reply.code(400).send({ error: 'INVALID_ADDRESS', message: 'Invalid EVM address' });
    }

    const nonce = crypto.randomBytes(16).toString('hex');
    const now = getNow();
    const expiresAt = new Date(now.getTime() + 5 * 60_000);

    await deps.store.createNonce(normalizedAddress, nonce, expiresAt);
    const message = buildSignInMessage(normalizedAddress, nonce, deps.config.ME_EVM_CHAIN_ID);

    return reply.send({
      address: normalizedAddress,
      nonce,
      message,
      expiresAt: expiresAt.toISOString(),
    });
  });

  app.post('/api/auth/verify-signature', async (request, reply) => {
    const parsed = verifyRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'INVALID_REQUEST', details: parsed.error.flatten() });
    }

    let normalizedAddress: string;
    try {
      normalizedAddress = getAddress(parsed.data.address);
    } catch {
      return reply.code(400).send({ error: 'INVALID_ADDRESS', message: 'Invalid EVM address' });
    }

    const now = getNow();
    const expectedMessage = buildSignInMessage(
      normalizedAddress,
      parsed.data.nonce,
      deps.config.ME_EVM_CHAIN_ID
    );

    let recovered: string;
    try {
      recovered = getAddress(verifyMessage(expectedMessage, parsed.data.signature));
    } catch {
      return reply.code(401).send({ error: 'INVALID_SIGNATURE', message: 'Signature verification failed' });
    }

    if (recovered.toLowerCase() !== normalizedAddress.toLowerCase()) {
      return reply.code(401).send({
        error: 'SIGNATURE_MISMATCH',
        message: 'Recovered signer does not match address',
      });
    }

    const consumed = await deps.store.consumeNonce(normalizedAddress, parsed.data.nonce, now);
    if (!consumed) {
      return reply.code(401).send({
        error: 'INVALID_OR_EXPIRED_NONCE',
        message: 'Nonce missing, already used, or expired',
      });
    }

    const user = await deps.store.upsertWalletUser({
      evmAddress: normalizedAddress,
      meAddress: parsed.data.meAddress ?? normalizedAddress,
      addressType: parsed.data.addressType,
      now,
    });

    const rawSessionToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashSessionToken(rawSessionToken, deps.config.SESSION_SECRET);
    const sessionExpiresAt = new Date(now.getTime() + 24 * 60 * 60_000);

    await deps.store.createSession({
      userId: user.id,
      tokenHash,
      address: normalizedAddress,
      expiresAt: sessionExpiresAt,
    });

    await deps.store.writeAuditLog({
      actorId: user.id,
      actorRole: user.role,
      action: 'AUTH_LOGIN',
      targetType: 'USER',
      targetId: user.id,
      summaryJson: JSON.stringify({ addressType: parsed.data.addressType }),
    });

    reply.setCookie(SESSION_COOKIE_NAME, rawSessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: deps.config.NODE_ENV === 'production',
      expires: sessionExpiresAt,
    });

    return reply.send({
      user: {
        id: user.id,
        role: user.role,
        displayName: user.displayName,
        address: normalizedAddress,
      },
      expiresAt: sessionExpiresAt.toISOString(),
    });
  });

  app.get('/api/auth/me', async (request, reply) => {
    const rawCookie = request.cookies?.[SESSION_COOKIE_NAME];
    if (!rawCookie) {
      return reply.code(401).send({ error: 'UNAUTHORIZED', message: 'Not signed in' });
    }

    const tokenHash = hashSessionToken(rawCookie, deps.config.SESSION_SECRET);
    const session = await deps.store.findSessionByTokenHash(tokenHash, getNow());
    if (!session) {
      return reply.code(401).send({ error: 'SESSION_EXPIRED', message: 'Invalid or expired session' });
    }

    return reply.send({
      user: {
        id: session.userId,
        role: session.role,
        displayName: session.displayName,
        address: session.address,
      },
    });
  });

  app.post('/api/auth/logout', async (_request, reply) => {
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return reply.send({ ok: true });
  });

  app.post('/api/auth/demo-login', async (request, reply) => {
    if (deps.config.ME_ID_MODE !== 'demo') {
      return reply.code(403).send({
        error: 'DEMO_MODE_DISABLED',
        message: '目前伺服器為真實 ME SDK 模式，請使用 EIP-1193 錢包簽章登入（Demo 快速登入已停用）。',
      });
    }

    const body = (request.body ?? {}) as { persona?: 'alice' | 'bob' | 'organizer' };
    const persona = body.persona ?? 'alice';
    const demoAddresses: Record<string, { evm: string; me: string }> = DEMO_PERSONAS;
    const chosen = demoAddresses[persona] ?? demoAddresses.alice;
    const now = getNow();
    const user = await deps.store.upsertWalletUser({
      evmAddress: chosen.evm,
      meAddress: chosen.me,
      addressType: 'eth',
      now,
    });

    const rawSessionToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashSessionToken(rawSessionToken, deps.config.SESSION_SECRET);
    const sessionExpiresAt = new Date(now.getTime() + 24 * 60 * 60_000);

    await deps.store.createSession({
      userId: user.id,
      tokenHash,
      address: chosen.evm,
      expiresAt: sessionExpiresAt,
    });

    await deps.store.writeAuditLog({
      actorId: user.id,
      actorRole: user.role,
      action: 'AUTH_DEMO_LOGIN',
      targetType: 'USER',
      targetId: user.id,
      summaryJson: JSON.stringify({ persona, isDemo: true }),
    });

    reply.setCookie(SESSION_COOKIE_NAME, rawSessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: deps.config.NODE_ENV === 'production',
      expires: sessionExpiresAt,
    });

    return reply.send({
      isDemo: true,
      user: {
        id: user.id,
        role: user.role,
        displayName: user.displayName,
        address: chosen.evm,
      },
      expiresAt: sessionExpiresAt.toISOString(),
    });
  });
}

/** Fixed demo personas (ME_ID_MODE=demo only). Public placeholder addresses, not real wallets. */
export const DEMO_PERSONAS = {
  alice: {
    evm: '0x1111111111111111111111111111111111111111',
    me: 'me1demoalice000000000000000000000000001',
  },
  bob: {
    evm: '0x2222222222222222222222222222222222222222',
    me: 'me1demobob00000000000000000000000000002',
  },
  organizer: {
    evm: '0x3333333333333333333333333333333333333333',
    me: 'me1demoorganizer00000000000000000000003',
  },
} as const;
