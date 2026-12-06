import crypto from 'node:crypto';
import type { NoShowPolicy } from './deposits.js';
import type { AllocationMode } from './enums.js';

/**
 * Deposit / bond / resale / QR settings committed by the settingsHash (docs/SPEC_DEPOSIT_BOND.md §1).
 * Amounts must be normalized decimal MEC strings ("50", "12.5") so the hash is stable.
 */
export interface CanonicalDepositSettings {
  depositAmountMec: string;
  organizerBondMec: string;
  revealDeadline?: string;
  noShowPolicy: NoShowPolicy;
  resalePriceCap: boolean;
  qrRotationSec: number;
}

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
  /**
   * Optional for backward compatibility: when omitted the canonical JSON (and therefore the hash)
   * is byte-identical to the pre-deposit format. EventService always supplies it for new events.
   */
  deposit?: CanonicalDepositSettings;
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
  if (settings.deposit === undefined) {
    delete normalized.deposit;
  } else {
    const deposit: CanonicalDepositSettings = { ...settings.deposit };
    // An absent revealDeadline must not serialize as a key with an undefined value.
    if (deposit.revealDeadline === undefined) delete deposit.revealDeadline;
    normalized.deposit = deposit;
  }
  const canonicalJson = JSON.stringify(sortDeep(normalized));
  return ('0x' + crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex')) as `0x${string}`;
}
