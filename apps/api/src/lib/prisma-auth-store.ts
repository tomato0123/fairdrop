import crypto from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { AuthNonceRecord, AuthSessionRecord, AuthStore } from './auth-store.js';

export class PrismaAuthStore implements AuthStore {
  constructor(private readonly prisma: PrismaClient) {}

  async createNonce(address: string, nonce: string, expiresAt: Date): Promise<AuthNonceRecord> {
    const rec = await this.prisma.authNonce.create({
      data: {
        address: address.toLowerCase(),
        nonce,
        expiresAt,
      },
    });
    return rec;
  }

  async consumeNonce(address: string, nonce: string, now: Date): Promise<AuthNonceRecord | null> {
    const updated = await this.prisma.authNonce.updateMany({
      where: {
        address: address.toLowerCase(),
        nonce,
        usedAt: null,
        expiresAt: { gte: now },
      },
      data: { usedAt: now },
    });
    if (updated.count === 0) return null;
    return this.prisma.authNonce.findUnique({ where: { nonce } });
  }

  async upsertWalletUser(params: {
    evmAddress: string;
    meAddress: string;
    addressType: string;
    now: Date;
  }): Promise<{ id: string; role: string; displayName: string }> {
    const evmLower = params.evmAddress.toLowerCase();
    const existing = await this.prisma.walletAccount.findUnique({
      where: { evmAddress: evmLower },
      include: { user: true },
    });
    if (existing) {
      return {
        id: existing.user.id,
        role: existing.user.role,
        displayName: existing.user.displayName,
      };
    }

    const user = await this.prisma.user.create({
      data: {
        id: crypto.randomUUID(),
        displayName: `User_${evmLower.slice(2, 8)}`,
        role: 'PARTICIPANT',
        walletAccounts: {
          create: {
            meAddress: params.meAddress,
            evmAddress: evmLower,
            addressType: params.addressType,
            verifiedAt: params.now,
          },
        },
      },
    });
    return { id: user.id, role: user.role, displayName: user.displayName };
  }

  async findUserIdByAddress(evmAddress: string): Promise<string | null> {
    const row = await this.prisma.walletAccount.findUnique({
      where: { evmAddress: evmAddress.toLowerCase() },
      select: { userId: true },
    });
    return row?.userId ?? null;
  }

  async createSession(params: {
    userId: string;
    tokenHash: string;
    address: string;
    expiresAt: Date;
  }): Promise<void> {
    await this.prisma.authSession.create({
      data: {
        userId: params.userId,
        tokenHash: params.tokenHash,
        address: params.address.toLowerCase(),
        expiresAt: params.expiresAt,
      },
    });
  }

  async findSessionByTokenHash(tokenHash: string, now: Date): Promise<AuthSessionRecord | null> {
    const row = await this.prisma.authSession.findFirst({
      where: { tokenHash, expiresAt: { gt: now } },
      include: { user: true },
    });
    if (!row) return null;
    return {
      id: row.id,
      userId: row.userId,
      tokenHash: row.tokenHash,
      address: row.address,
      role: row.user.role,
      displayName: row.user.displayName,
      expiresAt: row.expiresAt,
    };
  }

  async writeAuditLog(entry: {
    actorId: string;
    actorRole: string;
    action: string;
    targetType: string;
    targetId: string;
    summaryJson: string;
  }): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorId: entry.actorId,
        actorRole: entry.actorRole,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        summaryJson: entry.summaryJson,
        source: 'API',
      },
    });
  }
}
