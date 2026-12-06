/**
 * Exact decimal MEC arithmetic. Amounts travel as decimal strings ("50", "12.5") and are computed as
 * bigint base units with 18 decimals (the native MEC precision on ME EVM), so there are no float
 * rounding errors and splits match what the FairDropEscrow contract does in wei.
 */
export const MEC_DECIMALS = 18;
const SCALE = 10n ** BigInt(MEC_DECIMALS);
const MEC_RE = /^(0|[1-9]\d*)(\.\d{1,18})?$/;

export function isValidMecAmount(value: string): boolean {
  return MEC_RE.test(value);
}

export function parseMec(value: string): bigint {
  if (!isValidMecAmount(value)) throw new Error(`Invalid MEC amount: ${value}`);
  const [whole, frac = ''] = value.split('.');
  return BigInt(whole) * SCALE + BigInt(frac.padEnd(MEC_DECIMALS, '0'));
}

export function formatMec(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const whole = abs / SCALE;
  const frac = abs % SCALE;
  const body =
    frac === 0n
      ? whole.toString()
      : `${whole}.${frac.toString().padStart(MEC_DECIMALS, '0').replace(/0+$/, '')}`;
  return negative ? `-${body}` : body;
}

/** Canonical form of a valid amount ("050" is rejected; "50.0" -> "50"). */
export function normalizeMec(value: string): string {
  return formatMec(parseMec(value));
}

/** Splits `total` evenly over `n` recipients; the indivisible remainder (dust) is returned separately. */
export function splitMec(total: bigint, n: number): { share: bigint; dust: bigint } {
  if (n <= 0) return { share: 0n, dust: total };
  const count = BigInt(n);
  const share = total / count;
  return { share, dust: total - share * count };
}
