import crypto from 'node:crypto';
import { bls12_381 } from '@noble/curves/bls12-381';

/**
 * drand Quicknet (bls-unchained-g1-rfc9380) parameters
 */
export const DRAND_QUICKNET_CHAIN_HASH =
  '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971';
export const DRAND_QUICKNET_PUBLIC_KEY =
  '83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a';
export const DRAND_QUICKNET_GENESIS_TIME = 1692803367;
export const DRAND_QUICKNET_PERIOD_SEC = 3;

export interface DrandBeaconRecord {
  name: string;
  chainHash: string;
  publicKeyHex: string;
  round: number;
  randomness: string;
  signature: string;
  fetchedAtIso?: string;
}

export function drandRoundMessage(round: number): Uint8Array {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(round), 0);
  return crypto.createHash('sha256').update(buf).digest();
}

export function computeNextDrandRoundAt(targetUnixSec: number): number {
  if (targetUnixSec <= DRAND_QUICKNET_GENESIS_TIME) return 1;
  return Math.ceil((targetUnixSec - DRAND_QUICKNET_GENESIS_TIME) / DRAND_QUICKNET_PERIOD_SEC) + 1;
}

/**
 * Verifies a drand Quicknet (unchained G1) beacon:
 * 1. randomness === sha256(signature)
 * 2. BLS12-381 short signature verification on G1 against publicKeyHex on G2
 */
export function verifyDrandBeacon(beacon: DrandBeaconRecord): {
  valid: boolean;
  error?: string;
} {
  try {
    if (!Number.isInteger(beacon.round) || beacon.round <= 0) {
      return { valid: false, error: 'Invalid drand round number' };
    }
    const sigHex = beacon.signature.replace(/^0x/i, '').toLowerCase();
    const randHex = beacon.randomness.replace(/^0x/i, '').toLowerCase();
    const pkHex = beacon.publicKeyHex.replace(/^0x/i, '').toLowerCase();

    if (!/^[0-9a-f]{192}$/.test(sigHex) && !/^[0-9a-f]{96}$/.test(sigHex)) {
      return { valid: false, error: 'Invalid BLS signature hex length' };
    }
    if (!/^[0-9a-f]{64}$/.test(randHex)) {
      return { valid: false, error: 'Invalid randomness hex length (expected 32 bytes)' };
    }
    if (!/^[0-9a-f]{96}$/.test(pkHex) && !/^[0-9a-f]{192}$/.test(pkHex)) {
      return { valid: false, error: 'Invalid BLS public key hex length' };
    }

    const sigBytes = Buffer.from(sigHex, 'hex');
    const derivedRandomness = crypto.createHash('sha256').update(sigBytes).digest('hex');
    if (derivedRandomness !== randHex) {
      return { valid: false, error: 'Beacon randomness does not match sha256(signature)' };
    }

    const msg = drandRoundMessage(beacon.round);
    const ok = bls12_381.verify(sigBytes, msg, Buffer.from(pkHex, 'hex'));
    if (!ok) {
      return { valid: false, error: 'BLS12-381 signature verification failed' };
    }
    return { valid: true };
  } catch (err) {
    return { valid: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function fetchDrandRound(
  round: number,
  baseUrl = `https://api.drand.sh/${DRAND_QUICKNET_CHAIN_HASH}`
): Promise<DrandBeaconRecord> {
  const res = await fetch(`${baseUrl}/public/${round}`);
  if (!res.ok) {
    throw new Error(`Failed to fetch drand round ${round}: HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    round: number;
    randomness: string;
    signature: string;
  };
  return {
    name: 'drand-quicknet',
    chainHash: DRAND_QUICKNET_CHAIN_HASH,
    publicKeyHex: DRAND_QUICKNET_PUBLIC_KEY,
    round: data.round,
    randomness: data.randomness,
    signature: data.signature,
    fetchedAtIso: new Date().toISOString(),
  };
}
