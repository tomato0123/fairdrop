import crypto from 'node:crypto';

/**
 * Derives a pseudonymous, event-scoped participant key from an ME ID DID.
 * Identical DIDs (via main account or bound ETH sub-account) yield identical keys
 * within the same event, while preventing cross-event correlation.
 */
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
