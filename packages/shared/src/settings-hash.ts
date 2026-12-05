import crypto from 'node:crypto';
import type { AllocationMode } from './enums.js';

export interface CanonicalEventSettings {
  title: string;
  venue: string;
  eventDateIso: string;
  allocationMode: AllocationMode;
  requireMeId: boolean;
  paymentTtlSec: number;
  allowTransfer: boolean;
  maxTransfers: number;
  timeoutPolicy: 'FASTPASS_WAITLIST' | 'LOTTERY_POOL';
  ticketTypes: Array<{
    name: string;
    price: string;
    totalQuantity: number;
    maxPerUser: number;
    fastPassQuota: number;
    lotteryQuota: number;
  }>;
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortDeep);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function computeCanonicalSettingsHash(settings: CanonicalEventSettings): `0x${string}` {
  const normalized: CanonicalEventSettings = {
    ...settings,
    ticketTypes: [...settings.ticketTypes].sort((a, b) => a.name.localeCompare(b.name)),
  };
  const canonicalJson = JSON.stringify(sortDeep(normalized));
  return ('0x' + crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex')) as `0x${string}`;
}
