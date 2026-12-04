import crypto from 'node:crypto';

export const LOTTERY_ALGORITHM_VERSION = 'fairdrop-lottery-v1.0.0';

export interface ParticipantEntry {
  participantKey: string; // HMAC(secret, eventId + ":" + did) - never raw DID/PII
  registeredAtIso: string;
  ticketTier: string;
}

export interface LotteryConfig {
  eventId: string;
  algorithmVersion: string;
  quota: number;
  seedCommitment: string; // hex sha256(secretSeed)
  beaconRound?: number;
}

export interface BeaconEvidence {
  provider: string;
  round: number;
  randomnessHex: string; // verified 32-byte hex from beacon (e.g., drand)
  signatureHex?: string;
}

export type LotteryStatus = 'COMPLETED' | 'CANCELLED_INVALID_REVEAL' | 'CANCELLED_MISSING_REVEAL';

export interface LotteryPublicBundle {
  config: LotteryConfig;
  canonicalParticipants: ParticipantEntry[];
  participantMerkleRoot: string;
  revealedSecretSeed?: string;
  beaconEvidence?: BeaconEvidence;
  status: LotteryStatus;
  cancelReason?: string;
  winners: string[];
  waitlist: string[];
  resultMerkleRoot: string;
}

export function sha256Hex(input: string | Buffer): string {
  return '0x' + crypto.createHash('sha256').update(input).digest('hex');
}

export function deriveParticipantKey(hmacSecret: string, eventId: string, did: string): string {
  if (!hmacSecret || !eventId || !did) {
    throw new Error('Missing hmacSecret, eventId, or did');
  }
  const normalizedDid = did.trim().toLowerCase();
  return (
    '0x' +
    crypto
      .createHmac('sha256', hmacSecret)
      .update(`${eventId}:${normalizedDid}`)
      .digest('hex')
  );
}

export function createSeedCommitment(secretSeed: string): string {
  if (!secretSeed || secretSeed.length < 16) {
    throw new Error('Secret seed must be at least 16 characters');
  }
  return sha256Hex(Buffer.from(secretSeed, 'utf8'));
}

export function canonicalizeParticipants(entries: ParticipantEntry[]): ParticipantEntry[] {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry.participantKey || !/^0x[0-9a-f]{64}$/i.test(entry.participantKey)) {
      throw new Error(`Invalid participantKey format: ${entry.participantKey}`);
    }
    const keyLower = entry.participantKey.toLowerCase();
    if (seen.has(keyLower)) {
      throw new Error(`Duplicate participant detected: ${keyLower}`);
    }
    seen.add(keyLower);
  }

  return [...entries]
    .map((e) => ({
      participantKey: e.participantKey.toLowerCase(),
      registeredAtIso: e.registeredAtIso,
      ticketTier: e.ticketTier,
    }))
    .sort((a, b) => a.participantKey.localeCompare(b.participantKey));
}

export function serializeCanonicalLeaf(entry: ParticipantEntry): string {
  return JSON.stringify({
    participantKey: entry.participantKey.toLowerCase(),
    registeredAtIso: entry.registeredAtIso,
    ticketTier: entry.ticketTier,
  });
}

export function computeMerkleRoot(leavesRaw: string[]): string {
  if (leavesRaw.length === 0) {
    return sha256Hex('EMPTY_MERKLE_TREE');
  }
  let level: Buffer[] = leavesRaw.map((leaf) =>
    crypto
      .createHash('sha256')
      .update(Buffer.concat([Buffer.from([0x00]), Buffer.from(leaf, 'utf8')]))
      .digest()
  );

  while (level.length > 1) {
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : left;
      const parent = crypto
        .createHash('sha256')
        .update(Buffer.concat([Buffer.from([0x01]), left, right]))
        .digest();
      next.push(parent);
    }
    level = next;
  }
  return '0x' + level[0].toString('hex');
}

export function computeParticipantMerkleRoot(entries: ParticipantEntry[]): string {
  const canonical = canonicalizeParticipants(entries);
  return computeMerkleRoot(canonical.map(serializeCanonicalLeaf));
}

export function computeResultMerkleRoot(
  eventId: string,
  status: LotteryStatus,
  winners: string[],
  waitlist: string[]
): string {
  const leaves = [
    `META:${eventId}:${status}`,
    ...winners.map((w, idx) => `WINNER:${idx}:${w.toLowerCase()}`),
    ...waitlist.map((w, idx) => `WAITLIST:${idx}:${w.toLowerCase()}`),
  ];
  return computeMerkleRoot(leaves);
}

export function executeDeterministicLottery(params: {
  config: LotteryConfig;
  participants: ParticipantEntry[];
  revealedSecretSeed?: string;
  beaconEvidence?: BeaconEvidence;
}): LotteryPublicBundle {
  const { config, participants, revealedSecretSeed, beaconEvidence } = params;

  if (config.algorithmVersion !== LOTTERY_ALGORITHM_VERSION) {
    throw new Error(`Unsupported algorithmVersion: ${config.algorithmVersion}`);
  }
  if (config.quota < 0 || !Number.isInteger(config.quota)) {
    throw new Error('Invalid quota');
  }

  const canonicalParticipants = canonicalizeParticipants(participants);
  const participantMerkleRoot = computeMerkleRoot(
    canonicalParticipants.map(serializeCanonicalLeaf)
  );

  // Missing reveal handling -> deterministic CANCEL state
  if (!revealedSecretSeed) {
    const status: LotteryStatus = 'CANCELLED_MISSING_REVEAL';
    return {
      config,
      canonicalParticipants,
      participantMerkleRoot,
      beaconEvidence,
      status,
      cancelReason: 'Organizer failed to reveal secretSeed before deadline',
      winners: [],
      waitlist: [],
      resultMerkleRoot: computeResultMerkleRoot(config.eventId, status, [], []),
    };
  }

  // Verify seed commitment
  const actualCommitment = sha256Hex(Buffer.from(revealedSecretSeed, 'utf8'));
  if (actualCommitment.toLowerCase() !== config.seedCommitment.toLowerCase()) {
    const status: LotteryStatus = 'CANCELLED_INVALID_REVEAL';
    return {
      config,
      canonicalParticipants,
      participantMerkleRoot,
      revealedSecretSeed,
      beaconEvidence,
      status,
      cancelReason: `Commitment mismatch: expected ${config.seedCommitment}, got ${actualCommitment}`,
      winners: [],
      waitlist: [],
      resultMerkleRoot: computeResultMerkleRoot(config.eventId, status, [], []),
    };
  }

  // Check beacon round binding if configured
  if (config.beaconRound !== undefined) {
    if (
      !beaconEvidence ||
      beaconEvidence.round !== config.beaconRound ||
      !/^(0x)?[0-9a-f]{64}$/i.test(beaconEvidence.randomnessHex)
    ) {
      const status: LotteryStatus = 'CANCELLED_INVALID_REVEAL';
      return {
        config,
        canonicalParticipants,
        participantMerkleRoot,
        revealedSecretSeed,
        beaconEvidence,
        status,
        cancelReason: 'Missing or mismatched public randomness beacon evidence',
        winners: [],
        waitlist: [],
        resultMerkleRoot: computeResultMerkleRoot(config.eventId, status, [], []),
      };
    }
  }

  const beaconHexNormalized = beaconEvidence
    ? beaconEvidence.randomnessHex.replace(/^0x/i, '').toLowerCase()
    : 'none';

  // Derive combined master seed from all locked inputs
  const masterSeed = crypto
    .createHash('sha256')
    .update(
      [
        LOTTERY_ALGORITHM_VERSION,
        config.eventId,
        participantMerkleRoot,
        revealedSecretSeed,
        beaconHexNormalized,
      ].join('|'),
      'utf8'
    )
    .digest();

  // Score each canonical participant deterministically via HMAC-SHA256(masterSeed, participantKey)
  const scored = canonicalParticipants.map((p) => {
    const scoreHex = crypto
      .createHmac('sha256', masterSeed)
      .update(p.participantKey, 'utf8')
      .digest('hex');
    return {
      participantKey: p.participantKey,
      scoreHex,
    };
  });

  scored.sort((a, b) => {
    const cmp = a.scoreHex.localeCompare(b.scoreHex);
    return cmp !== 0 ? cmp : a.participantKey.localeCompare(b.participantKey);
  });

  const winnerCount = Math.min(config.quota, scored.length);
  const winners = scored.slice(0, winnerCount).map((s) => s.participantKey);
  const waitlist = scored.slice(winnerCount).map((s) => s.participantKey);
  const status: LotteryStatus = 'COMPLETED';
  const resultMerkleRoot = computeResultMerkleRoot(config.eventId, status, winners, waitlist);

  return {
    config,
    canonicalParticipants,
    participantMerkleRoot,
    revealedSecretSeed,
    beaconEvidence,
    status,
    winners,
    waitlist,
    resultMerkleRoot,
  };
}

export function verifyLotteryBundle(bundle: LotteryPublicBundle): {
  valid: boolean;
  errors: string[];
  recomputed?: LotteryPublicBundle;
} {
  const errors: string[] = [];
  try {
    const recomputed = executeDeterministicLottery({
      config: bundle.config,
      participants: bundle.canonicalParticipants,
      revealedSecretSeed: bundle.revealedSecretSeed,
      beaconEvidence: bundle.beaconEvidence,
    });

    if (recomputed.participantMerkleRoot !== bundle.participantMerkleRoot) {
      errors.push(
        `Participant Merkle Root mismatch: bundle=${bundle.participantMerkleRoot}, recomputed=${recomputed.participantMerkleRoot}`
      );
    }
    if (recomputed.status !== bundle.status) {
      errors.push(`Status mismatch: bundle=${bundle.status}, recomputed=${recomputed.status}`);
    }
    if (recomputed.resultMerkleRoot !== bundle.resultMerkleRoot) {
      errors.push(
        `Result Merkle Root mismatch: bundle=${bundle.resultMerkleRoot}, recomputed=${recomputed.resultMerkleRoot}`
      );
    }
    if (JSON.stringify(recomputed.winners) !== JSON.stringify(bundle.winners)) {
      errors.push('Winners list does not match deterministic recomputation');
    }
    if (JSON.stringify(recomputed.waitlist) !== JSON.stringify(bundle.waitlist)) {
      errors.push('Waitlist order does not match deterministic recomputation');
    }

    return {
      valid: errors.length === 0,
      errors,
      recomputed,
    };
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    return { valid: false, errors };
  }
}
