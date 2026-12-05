import crypto from 'node:crypto';
import { FastPassServiceV2, PrismaAllocationRepository } from '@fairdrop/allocation';
import { deriveParticipantKey } from '@fairdrop/me-sdk-adapter';
import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import { Wallet } from 'ethers';
import { afterAll, describe, expect, it } from 'vitest';
import { buildSignInMessage } from '../src/routes/auth.js';
import { PrismaAuthStore } from '../src/lib/prisma-auth-store.js';

dotenv.config();

const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)('PostgreSQL Real DB Integration: Auth & 120-Concurrent FastPass', () => {
  const prisma = new PrismaClient();

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('persists AuthNonce, User, WalletAccount, and Session in PostgreSQL', async () => {
    const store = new PrismaAuthStore(prisma);
    const wallet = Wallet.createRandom();
    const nonce = crypto.randomBytes(16).toString('hex');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 300_000);

    await store.createNonce(wallet.address, nonce, expiresAt);
    const consumed = await store.consumeNonce(wallet.address, nonce, now);
    expect(consumed?.nonce).toBe(nonce);

    // Second consume MUST return null
    const replay = await store.consumeNonce(wallet.address, nonce, now);
    expect(replay).toBeNull();

    const user = await store.upsertWalletUser({
      evmAddress: wallet.address,
      meAddress: `me1test${wallet.address.slice(2, 16).toLowerCase()}`,
      addressType: 'eth',
      now,
    });
    expect(user.id).toBeDefined();

    const tokenHash = crypto.createHash('sha256').update(nonce).digest('hex');
    await store.createSession({
      userId: user.id,
      tokenHash,
      address: wallet.address,
      expiresAt,
    });
    const session = await store.findSessionByTokenHash(tokenHash, now);
    expect(session?.userId).toBe(user.id);
    expect(buildSignInMessage(wallet.address, nonce, 400)).toContain(wallet.address);

    // Cleanup test user
    await prisma.authNonce.deleteMany({ where: { nonce } });
    await prisma.user.delete({ where: { id: user.id } });
  });

  it('enforces zero oversell across 50 concurrent FastPass requests on real PostgreSQL FOR UPDATE', async () => {
    const orgId = crypto.randomUUID();
    const eventId = crypto.randomUUID();
    const ticketTypeId = crypto.randomUUID();

    await prisma.user.create({
      data: { id: orgId, displayName: 'DB_Test_Organizer', role: 'ORGANIZER' },
    });
    await prisma.event.create({
      data: {
        id: eventId,
        organizerId: orgId,
        title: 'DB Concurrency Test Event',
        description: 'Testing PostgreSQL row locking',
        venue: 'Taipei',
        eventDate: new Date(Date.now() + 86_400_000),
        allocationMode: 'FASTPASS',
        status: 'SALES_OPEN',
        salesOpensAt: new Date(Date.now() - 60_000),
        paymentTtlSec: 900,
        ticketTypes: {
          create: {
            id: ticketTypeId,
            name: 'GA',
            price: '1000.00',
            totalQuantity: 10,
            maxPerUser: 1,
            allocationPools: {
              create: {
                eventId,
                poolType: 'FASTPASS',
                initialQuantity: 10,
                currentQuantity: 10,
              },
            },
          },
        },
      },
    });

    const repo = new PrismaAllocationRepository(prisma);
    const svc = new FastPassServiceV2(repo, 'db-test-queue-secret-32-chars-min');
    const keys = Array.from({ length: 50 }, (_, i) =>
      deriveParticipantKey('db-test-part-secret-32-chars-min', eventId, `did:me:pg_${i + 1}`)
    );

    const results = await Promise.all(
      keys.map((k) => svc.enterQueue({ eventId, participantKey: k, quantity: 1 }))
    );

    const reserved = results.filter((r) => r.record.status === 'RESERVED');
    const waitlisted = results.filter((r) => r.record.status === 'WAITLISTED');
    expect(reserved.length).toBe(10);
    expect(waitlisted.length).toBe(40);

    const sequences = results.map((r) => r.record.sequence).sort((a, b) => a - b);
    expect(sequences[0]).toBe(1);
    expect(sequences[49]).toBe(50);

    // Cleanup
    await prisma.event.delete({ where: { id: eventId } });
    await prisma.user.delete({ where: { id: orgId } });
  }, 30_000);
});
