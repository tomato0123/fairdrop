import crypto from 'node:crypto';

export interface AuthNonceRecord {
  id: string;
  address: string;
  nonce: string;
  expiresAt: Date;
  usedAt: Date | null;
}

export interface AuthSessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  address: string;
  role: string;
  displayName: string;
  expiresAt: Date;
}

/** A successful ME ID check stored on the user (no raw DID: only its reference hash). */
export interface VerifiedIdentityRecord {
  didReferenceHash: string;
  source: string;
  kycLevel?: string;
  isDemo: boolean;
  verifiedAtIso: string;
}

export interface AuthStore {
  createNonce(address: string, nonce: string, expiresAt: Date): Promise<AuthNonceRecord>;
  consumeNonce(address: string, nonce: string, now: Date): Promise<AuthNonceRecord | null>;
  upsertWalletUser(params: {
    evmAddress: string;
    meAddress: string;
    addressType: string;
    now: Date;
  }): Promise<{ id: string; role: string; displayName: string }>;
  findUserIdByAddress?(evmAddress: string): Promise<string | null>;
  createSession(params: {
    userId: string;
    tokenHash: string;
    address: string;
    expiresAt: Date;
  }): Promise<void>;
  findSessionByTokenHash(tokenHash: string, now: Date): Promise<AuthSessionRecord | null>;
  writeAuditLog(entry: {
    actorId: string;
    actorRole: string;
    action: string;
    targetType: string;
    targetId: string;
    summaryJson: string;
  }): Promise<void>;
  listAuditLogs?(limit?: number): Promise<Array<Record<string, unknown>>>;
  saveVerifiedIdentity?(userId: string, rec: VerifiedIdentityRecord): Promise<void>;
  findVerifiedIdentity?(userId: string): Promise<VerifiedIdentityRecord | null>;
}

export class InMemoryAuthStore implements AuthStore {
  private nonces = new Map<string, AuthNonceRecord>();
  private users = new Map<string, { id: string; role: string; displayName: string }>();
  private sessions = new Map<string, AuthSessionRecord>();
  private identities = new Map<string, VerifiedIdentityRecord>();
  public auditLogs: Array<Record<string, unknown>> = [];

  async createNonce(address: string, nonce: string, expiresAt: Date): Promise<AuthNonceRecord> {
    const rec: AuthNonceRecord = {
      id: crypto.randomUUID(),
      address: address.toLowerCase(),
      nonce,
      expiresAt,
      usedAt: null,
    };
    this.nonces.set(nonce, rec);
    return rec;
  }

  async consumeNonce(address: string, nonce: string, now: Date): Promise<AuthNonceRecord | null> {
    const rec = this.nonces.get(nonce);
    if (!rec) return null;
    if (rec.address !== address.toLowerCase()) return null;
    if (rec.usedAt !== null) return null;
    if (now > rec.expiresAt) return null;
    rec.usedAt = now;
    return rec;
  }

  async upsertWalletUser(params: {
    evmAddress: string;
  }): Promise<{ id: string; role: string; displayName: string }> {
    const key = params.evmAddress.toLowerCase();
    let user = this.users.get(key);
    if (!user) {
      user = {
        id: crypto.randomUUID(),
        role: 'PARTICIPANT',
        displayName: `User_${key.slice(2, 8)}`,
      };
      this.users.set(key, user);
    }
    return user;
  }

  async findUserIdByAddress(evmAddress: string): Promise<string | null> {
    const user = this.users.get(evmAddress.toLowerCase());
    return user?.id ?? null;
  }

  async createSession(params: {
    userId: string;
    tokenHash: string;
    address: string;
    expiresAt: Date;
  }): Promise<void> {
    const user = [...this.users.values()].find((u) => u.id === params.userId);
    this.sessions.set(params.tokenHash, {
      id: crypto.randomUUID(),
      userId: params.userId,
      tokenHash: params.tokenHash,
      address: params.address.toLowerCase(),
      role: user?.role ?? 'PARTICIPANT',
      displayName: user?.displayName ?? 'Participant',
      expiresAt: params.expiresAt,
    });
  }

  async findSessionByTokenHash(tokenHash: string, now: Date): Promise<AuthSessionRecord | null> {
    const s = this.sessions.get(tokenHash);
    if (!s || now > s.expiresAt) return null;
    return s;
  }

  async writeAuditLog(entry: {
    actorId: string;
    actorRole: string;
    action: string;
    targetType: string;
    targetId: string;
    summaryJson: string;
  }): Promise<void> {
    this.auditLogs.push({ ...entry, createdAt: new Date().toISOString() });
  }

  async saveVerifiedIdentity(userId: string, rec: VerifiedIdentityRecord): Promise<void> {
    this.identities.set(userId, { ...rec });
  }

  async findVerifiedIdentity(userId: string): Promise<VerifiedIdentityRecord | null> {
    const rec = this.identities.get(userId);
    return rec ? { ...rec } : null;
  }

  async listAuditLogs(limit = 50): Promise<Array<Record<string, unknown>>> {
    return [...this.auditLogs].reverse().slice(0, limit);
  }
}
