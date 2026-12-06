import {
  MeIdAdapterError,
  deriveParticipantKey,
  type MeSdkIdentityAdapter,
  type VerifiedIdentityResult,
} from '@fairdrop/me-sdk-adapter';
import type { AuthStore, VerifiedIdentityRecord } from '../lib/auth-store.js';

/**
 * One person = one participantKey per event.
 *
 * The participantKey used to be HMAC(eventId, userId), and a user is created per wallet, so one person
 * with two wallets bound to the same ME ID got two lottery entries, two queue slots and twice
 * maxPerUser. Now the key is derived from the verified ME ID (its didReferenceHash, a hash of the
 * normalized DID), so every wallet of the same ME ID maps to the same key in the same event.
 *
 * - The verified identity is stored on the user (AuthStore.saveVerifiedIdentity) the first time an
 *   ME ID check succeeds for that user's session wallet (identity routes, or lazily on first use).
 * - Events with requireMeId=true refuse users without a verified ME ID (ME_ID_REQUIRED).
 * - Events with requireMeId=false use the ME ID key when one is already on file, otherwise fall back to
 *   the per-user key (no network lookup for those events).
 */

export interface SessionLike {
  userId: string;
  address: string;
}

export interface EventIdentityRule {
  id: string;
  requireMeId: boolean;
}

export type ParticipantKeyResult =
  | { ok: true; participantKey: string; verified: boolean }
  | { ok: false; statusCode: number; error: 'ME_ID_REQUIRED' | 'ME_ID_LOOKUP_FAILED'; message: string };

export class ParticipantIdentityService {
  private verified = new Map<string, VerifiedIdentityRecord>();

  constructor(
    private readonly deps: {
      adapter: MeSdkIdentityAdapter;
      authStore: AuthStore;
      participantHmacSecret: string;
    }
  ) {}

  private didKey(eventId: string, didReferenceHash: string): string {
    return deriveParticipantKey(this.deps.participantHmacSecret, eventId, `meid:${didReferenceHash}`);
  }

  private userKey(eventId: string, userId: string): string {
    return deriveParticipantKey(this.deps.participantHmacSecret, eventId, userId);
  }

  /** Records a successful ME ID check for a user (called by identity routes and lazy verification). */
  async recordVerified(userId: string, result: VerifiedIdentityResult, now = new Date()): Promise<void> {
    if (!result.eligible) return;
    const rec: VerifiedIdentityRecord = {
      didReferenceHash: result.didReferenceHash,
      source: result.source,
      kycLevel: result.kycLevel,
      isDemo: result.isDemo,
      verifiedAtIso: now.toISOString(),
    };
    this.verified.set(userId, rec);
    await this.deps.authStore.saveVerifiedIdentity?.(userId, rec);
  }

  /** Verified identity on file (memory first, then the auth store). */
  async getVerified(userId: string): Promise<VerifiedIdentityRecord | undefined> {
    const cached = this.verified.get(userId);
    if (cached) return cached;
    const stored = await this.deps.authStore.findVerifiedIdentity?.(userId);
    if (stored) this.verified.set(userId, stored);
    return stored ?? undefined;
  }

  /** Synchronous lookup of an already-verified identity (memory only). */
  cachedVerified(userId: string): VerifiedIdentityRecord | undefined {
    return this.verified.get(userId);
  }

  /** Verified identity, querying the ME ID adapter for the session wallet if none is on file yet. */
  async ensureVerified(
    session: SessionLike
  ): Promise<{ ok: true; identity: VerifiedIdentityRecord } | { ok: false; lookupFailed: boolean; reason: string }> {
    const existing = await this.getVerified(session.userId);
    if (existing) return { ok: true, identity: existing };
    try {
      const res = await this.deps.adapter.verifyByAddressOrSubAccount({
        address: session.address,
        addressType: 'eth',
      });
      await this.recordVerified(session.userId, res);
      return { ok: true, identity: this.verified.get(session.userId)! };
    } catch (err) {
      if (err instanceof MeIdAdapterError) {
        return { ok: false, lookupFailed: err.code === 'NETWORK_ERROR', reason: err.code };
      }
      return { ok: false, lookupFailed: true, reason: 'UNKNOWN' };
    }
  }

  /**
   * participantKey for a session in an event, verifying the ME ID when the event requires it.
   * Pass `ev` undefined for events not known to EventService (treated as requireMeId=false).
   */
  async participantKeyForSession(session: SessionLike, ev: EventIdentityRule | undefined, eventId: string): Promise<ParticipantKeyResult> {
    if (ev?.requireMeId) {
      const v = await this.ensureVerified(session);
      if (!v.ok) {
        return v.lookupFailed
          ? {
              ok: false,
              statusCode: 503,
              error: 'ME_ID_LOOKUP_FAILED',
              message: 'ME ID 查詢暫時無法完成（ME 節點無回應），請稍後再試',
            }
          : {
              ok: false,
              statusCode: 403,
              error: 'ME_ID_REQUIRED',
              message: '此活動需要完成 ME ID 驗證才能參加（一人一個 ME ID 只能參加一次）',
            };
      }
      return { ok: true, participantKey: this.didKey(eventId, v.identity.didReferenceHash), verified: true };
    }
    const existing = await this.getVerified(session.userId);
    if (existing) {
      return { ok: true, participantKey: this.didKey(eventId, existing.didReferenceHash), verified: true };
    }
    return { ok: true, participantKey: this.userKey(eventId, session.userId), verified: false };
  }

  /**
   * Read-only key (no network): the key the user would have now, or undefined when the event requires
   * an ME ID that is not on file yet. Used by status/list endpoints.
   */
  async peekParticipantKey(userId: string, ev: EventIdentityRule | undefined, eventId: string): Promise<string | undefined> {
    const existing = await this.getVerified(userId);
    if (existing) return this.didKey(eventId, existing.didReferenceHash);
    if (ev?.requireMeId) return undefined;
    return this.userKey(eventId, userId);
  }
}
