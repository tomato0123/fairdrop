import { describe, expect, it } from 'vitest';
import { computeCanonicalSettingsHash, type CanonicalEventSettings } from '../src/index.js';

const LEGACY: CanonicalEventSettings = {
  title: 'FAIRDROP LIVE 2026',
  venue: 'Taipei Arena',
  eventDateIso: '2026-12-20T12:00:00Z',
  allocationMode: 'HYBRID',
  requireMeId: true,
  paymentTtlSec: 900,
  allowTransfer: true,
  maxTransfers: 1,
  timeoutPolicy: 'FASTPASS_WAITLIST',
  ticketTypes: [
    { name: 'VIP', price: '3800', totalQuantity: 100, maxPerUser: 2, fastPassQuota: 70, lotteryQuota: 30 },
  ],
};

const DEPOSIT = {
  depositAmountMec: '50',
  organizerBondMec: '500',
  revealDeadline: '2026-12-10T00:00:00.000Z',
  noShowPolicy: 'TO_ATTENDEES' as const,
  resalePriceCap: true,
  qrRotationSec: 30,
};

describe('canonical settingsHash', () => {
  it('keeps the pre-deposit hash byte-identical when no deposit block is given (frozen vector)', () => {
    expect(computeCanonicalSettingsHash(LEGACY)).toBe(
      '0xf9c76146e65c2a2ae0f2df5235088b4e5eb642723aad275191728e341ac8f990'
    );
  });

  it('is independent of ticket type and key order', () => {
    const a = computeCanonicalSettingsHash({
      ...LEGACY,
      ticketTypes: [
        { name: 'B', price: '1', totalQuantity: 1, maxPerUser: 1, fastPassQuota: 1, lotteryQuota: 0 },
        { name: 'A', price: '2', totalQuantity: 2, maxPerUser: 1, fastPassQuota: 2, lotteryQuota: 0 },
      ],
      deposit: DEPOSIT,
    });
    const b = computeCanonicalSettingsHash({
      deposit: { qrRotationSec: 30, resalePriceCap: true, noShowPolicy: 'TO_ATTENDEES', revealDeadline: DEPOSIT.revealDeadline, organizerBondMec: '500', depositAmountMec: '50' },
      ...LEGACY,
      ticketTypes: [
        { name: 'A', price: '2', totalQuantity: 2, maxPerUser: 1, fastPassQuota: 2, lotteryQuota: 0 },
        { name: 'B', price: '1', totalQuantity: 1, maxPerUser: 1, fastPassQuota: 1, lotteryQuota: 0 },
      ],
    });
    expect(a).toBe(b);
  });

  it('commits to every deposit setting: changing any one of them changes the hash', () => {
    const base = computeCanonicalSettingsHash({ ...LEGACY, deposit: DEPOSIT });
    expect(base).not.toBe(computeCanonicalSettingsHash(LEGACY));
    const variants = [
      { depositAmountMec: '51' },
      { organizerBondMec: '0' },
      { revealDeadline: '2026-12-11T00:00:00.000Z' },
      { revealDeadline: undefined },
      { noShowPolicy: 'TO_ORGANIZER' as const },
      { resalePriceCap: false },
      { qrRotationSec: 60 },
    ];
    const hashes = new Set([base]);
    for (const v of variants) {
      const h = computeCanonicalSettingsHash({ ...LEGACY, deposit: { ...DEPOSIT, ...v } });
      expect(h).not.toBe(base);
      hashes.add(h);
    }
    expect(hashes.size).toBe(variants.length + 1);
  });

  it('treats an undefined revealDeadline the same as an absent one', () => {
    const { revealDeadline: _omit, ...noDeadline } = DEPOSIT;
    expect(computeCanonicalSettingsHash({ ...LEGACY, deposit: { ...DEPOSIT, revealDeadline: undefined } })).toBe(
      computeCanonicalSettingsHash({ ...LEGACY, deposit: noDeadline })
    );
  });
});
