import crypto from 'node:crypto';
import type { BlockchainRecordStatus } from '@fairdrop/shared';

export interface ChainRecord {
  id: string;
  eventId: string;
  recordType: string;
  dataHash: string;
  chainId: string;
  network: 'TESTNET' | 'LOCAL';
  contractAddress: string;
  txHash?: string;
  blockHeight?: number;
  status: BlockchainRecordStatus;
  retryCount: number;
  idempotencyKey: string;
  lastError?: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface ChainBroadcaster {
  submit(record: ChainRecord): Promise<{ txHash: string }>;
  checkReceipt(txHash: string): Promise<{
    state: 'PENDING' | 'CONFIRMED' | 'FAILED';
    blockHeight?: number;
    error?: string;
  }>;
}

export class BlockchainOutboxService {
  private records = new Map<string, ChainRecord>();
  private byIdempotency = new Map<string, string>();

  constructor(
    private readonly broadcaster: ChainBroadcaster,
    private readonly maxRetries = 3
  ) {}

  enqueue(params: {
    eventId: string;
    recordType: string;
    dataHash: string;
    chainId: string;
    network: 'TESTNET' | 'LOCAL';
    contractAddress: string;
    idempotencyKey: string;
  }): { record: ChainRecord; deduplicated: boolean } {
    const existingId = this.byIdempotency.get(params.idempotencyKey);
    if (existingId) {
      return { record: { ...this.records.get(existingId)! }, deduplicated: true };
    }

    const now = new Date().toISOString();
    const record: ChainRecord = {
      id: crypto.randomUUID(),
      eventId: params.eventId,
      recordType: params.recordType,
      dataHash: params.dataHash,
      chainId: params.chainId,
      network: params.network,
      contractAddress: params.contractAddress,
      status: 'QUEUED',
      retryCount: 0,
      idempotencyKey: params.idempotencyKey,
      createdAtIso: now,
      updatedAtIso: now,
    };
    this.records.set(record.id, record);
    this.byIdempotency.set(params.idempotencyKey, record.id);
    return { record: { ...record }, deduplicated: false };
  }

  /**
   * Process one tick of the outbox:
   * - QUEUED -> SUBMITTED -> PENDING (never marks CONFIRMED on submit!)
   * - PENDING -> CONFIRMED | FAILED (based on receipt)
   * - RPC errors retry up to maxRetries before marking FAILED
   */
  async processTick(): Promise<{ processed: number }> {
    let processed = 0;
    for (const rec of this.records.values()) {
      if (rec.status === 'QUEUED') {
        processed++;
        try {
          rec.status = 'SUBMITTED';
          const { txHash } = await this.broadcaster.submit(rec);
          rec.txHash = txHash;
          rec.status = 'PENDING';
          rec.lastError = undefined;
        } catch (err) {
          rec.retryCount += 1;
          rec.lastError = err instanceof Error ? err.message : String(err);
          rec.status = rec.retryCount >= this.maxRetries ? 'FAILED' : 'QUEUED';
        }
        rec.updatedAtIso = new Date().toISOString();
      } else if (rec.status === 'PENDING' && rec.txHash) {
        processed++;
        try {
          const receipt = await this.broadcaster.checkReceipt(rec.txHash);
          if (receipt.state === 'CONFIRMED') {
            rec.status = 'CONFIRMED';
            rec.blockHeight = receipt.blockHeight;
          } else if (receipt.state === 'FAILED') {
            rec.status = 'FAILED';
            rec.lastError = receipt.error ?? 'Transaction reverted on-chain';
          }
        } catch (err) {
          rec.lastError = err instanceof Error ? err.message : String(err);
        }
        rec.updatedAtIso = new Date().toISOString();
      }
    }
    return { processed };
  }

  getByEvent(eventId: string): ChainRecord[] {
    return [...this.records.values()]
      .filter((r) => r.eventId === eventId)
      .map((r) => ({ ...r }));
  }

  getByTxHash(txHash: string): ChainRecord | undefined {
    for (const r of this.records.values()) {
      if (r.txHash === txHash) return { ...r };
    }
    return undefined;
  }
}
