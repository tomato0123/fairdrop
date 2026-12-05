export const FAIRDROP_EIP712_DOMAIN_NAME = 'FairDropProofRegistry';
export const FAIRDROP_EIP712_DOMAIN_VERSION = '1';

export const ATTESTATION_EIP712_TYPES = {
  Attestation: [
    { name: 'eventId', type: 'bytes32' },
    { name: 'participantNullifier', type: 'bytes32' },
    { name: 'subjectAddress', type: 'address' },
    { name: 'purpose', type: 'bytes32' },
    { name: 'maxTickets', type: 'uint32' },
    { name: 'issuedAt', type: 'uint64' },
    { name: 'expiresAt', type: 'uint64' },
    { name: 'nonce', type: 'uint64' },
    { name: 'schemaVersion', type: 'uint16' },
  ],
} as const;

export interface Eip712AttestationMessage {
  eventId: `0x${string}`;
  participantNullifier: `0x${string}`;
  subjectAddress: `0x${string}`;
  purpose: `0x${string}`;
  maxTickets: number;
  issuedAt: bigint;
  expiresAt: bigint;
  nonce: bigint;
  schemaVersion: number;
}
