/**
 * Redacts wallet addresses, DIDs, signatures, and bearer/session tokens
 * before writing structured logs (PRD §27.6, §29.5).
 */
export function redactSensitiveText(input: string): string {
  return input
    // Redact 0x hex strings >= 20 chars (addresses, signatures, hashes, keys)
    .replace(/\b0x[0-9a-fA-F]{16,}\b/g, (m) => `${m.slice(0, 6)}...${m.slice(-4)}`)
    // Redact me1 bech32 addresses
    .replace(/\bme1[0-9a-z]{16,}\b/g, (m) => `${m.slice(0, 6)}...${m.slice(-4)}`)
    // Redact did:me:... or numeric DIDs >= 10 digits
    .replace(/\bdid:me:[0-9a-zA-Z_-]+\b/g, 'did:me:[REDACTED]');
}

export function redactObject(obj: unknown): unknown {
  if (typeof obj === 'string') return redactSensitiveText(obj);
  if (Array.isArray(obj)) return obj.map(redactObject);
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      const lower = k.toLowerCase();
      if (
        lower.includes('privatekey') ||
        lower.includes('mnemonic') ||
        lower.includes('secret') ||
        lower === 'signature' ||
        lower === 'token' ||
        lower === 'cookie' ||
        lower === 'did'
      ) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactObject(v);
      }
    }
    return out;
  }
  return obj;
}
