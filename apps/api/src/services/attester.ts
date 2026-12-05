import crypto from 'node:crypto';
import {
  ATTESTATION_EIP712_TYPES,
  FAIRDROP_EIP712_DOMAIN_NAME,
  FAIRDROP_EIP712_DOMAIN_VERSION,
  type Eip712AttestationMessage,
} from '@fairdrop/shared';
import { Wallet, getAddress, keccak256, toUtf8Bytes } from 'ethers';

export interface AttesterServiceConfig {
  privateKey: string;
  signerKeyId: string;
  chainId: number;
  verifyingContract: string;
  ttlSeconds?: number;
}

export interface IssuedAttestationRecord {
  id: string;
  eventId: string;
  participantNullifier: string;
  subjectAddress: string;
  signerKeyId: string;
  attesterAddress: string;
  message: Eip712AttestationMessage;
  signature: string;
  expiresAt: Date;
  status: 'ISSUED' | 'CONSUMED' | 'REVOKED' | 'EXPIRED';
}

export class AttesterService {
  private readonly wallet: Wallet;
  private readonly ttlSeconds: number;
  private records = new Map<string, IssuedAttestationRecord>();
  private nextNonce = 1n;

  constructor(private readonly config: AttesterServiceConfig) {
    if (!config.privateKey) {
      throw new Error('ATTESTER_PRIVATE_KEY is required');
    }
    this.wallet = new Wallet(config.privateKey);
    this.ttlSeconds = config.ttlSeconds ?? 900;
  }

  get attesterAddress(): string {
    return this.wallet.address;
  }

  async issueAttestation(params: {
    eventIdBytes32: `0x${string}`;
    participantNullifier: `0x${string}`;
    subjectAddress: string;
    purpose: 'EVENT_REGISTRATION' | 'FASTPASS_ENTRY' | 'LOTTERY_ENTRY';
    maxTickets: number;
    nowSec?: number;
  }): Promise<IssuedAttestationRecord> {
    const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
    const expiresSec = nowSec + this.ttlSeconds;
    const nonce = this.nextNonce++;

    const message: Eip712AttestationMessage = {
      eventId: params.eventIdBytes32,
      participantNullifier: params.participantNullifier,
      subjectAddress: getAddress(params.subjectAddress) as `0x${string}`,
      purpose: keccak256(toUtf8Bytes(params.purpose)) as `0x${string}`,
      maxTickets: params.maxTickets,
      issuedAt: BigInt(nowSec),
      expiresAt: BigInt(expiresSec),
      nonce,
      schemaVersion: 1,
    };

    const domain = {
      name: FAIRDROP_EIP712_DOMAIN_NAME,
      version: FAIRDROP_EIP712_DOMAIN_VERSION,
      chainId: this.config.chainId,
      verifyingContract: getAddress(this.config.verifyingContract),
    };

    const signature = await this.wallet.signTypedData(
      domain,
      ATTESTATION_EIP712_TYPES as any,
      message
    );

    const record: IssuedAttestationRecord = {
      id: crypto.randomUUID(),
      eventId: params.eventIdBytes32,
      participantNullifier: params.participantNullifier,
      subjectAddress: message.subjectAddress,
      signerKeyId: this.config.signerKeyId,
      attesterAddress: this.wallet.address,
      message,
      signature,
      expiresAt: new Date(expiresSec * 1000),
      status: 'ISSUED',
    };

    this.records.set(record.id, record);
    return record;
  }

  revokeAttestation(id: string): boolean {
    const rec = this.records.get(id);
    if (!rec) return false;
    rec.status = 'REVOKED';
    return true;
  }

  getAttestation(id: string): IssuedAttestationRecord | undefined {
    return this.records.get(id);
  }
}
