import { describe, expect, it } from 'vitest';
import { BlockchainOutboxService, type ChainBroadcaster } from '../src/services/chain.js';

describe('M10 Blockchain Outbox Service (PRD §27.7, §32.6)', () => {
  it('shows PENDING after broadcast, CONFIRMED only after receipt, retries RPC errors, and deduplicates by idempotencyKey', async () => {
    let failNextSubmit = true;
    let confirmReceipt = false;

    const broadcaster: ChainBroadcaster = {
      submit: async () => {
        if (failNextSubmit) {
          failNextSubmit = false;
          throw new Error('RPC connection timeout');
        }
        return { txHash: '0xabc123' };
      },
      checkReceipt: async () => {
        if (!confirmReceipt) return { state: 'PENDING' };
        return { state: 'CONFIRMED', blockHeight: 5674000 };
      },
    };

    const outbox = new BlockchainOutboxService(broadcaster, 3);
    const first = outbox.enqueue({
      eventId: 'evt_1',
      recordType: 'EVENT_REGISTERED',
      dataHash: '0x' + '1'.repeat(64),
      chainId: '400',
      network: 'TESTNET',
      contractAddress: '0x0000000000000000000000000000000000000001',
      idempotencyKey: 'idem_evt_1_reg',
    });
    expect(first.deduplicated).toBe(false);

    // Duplicate enqueue returns existing record without creating a 2nd tx
    const dup = outbox.enqueue({
      eventId: 'evt_1',
      recordType: 'EVENT_REGISTERED',
      dataHash: '0x' + '1'.repeat(64),
      chainId: '400',
      network: 'TESTNET',
      contractAddress: '0x0000000000000000000000000000000000000001',
      idempotencyKey: 'idem_evt_1_reg',
    });
    expect(dup.deduplicated).toBe(true);
    expect(outbox.getByEvent('evt_1').length).toBe(1);

    // Tick 1: RPC error -> remains QUEUED with retryCount=1
    await outbox.processTick();
    let rec = outbox.getByEvent('evt_1')[0];
    expect(rec.status).toBe('QUEUED');
    expect(rec.retryCount).toBe(1);

    // Tick 2: Broadcast succeeds -> MUST be PENDING (NOT CONFIRMED yet)
    await outbox.processTick();
    rec = outbox.getByEvent('evt_1')[0];
    expect(rec.status).toBe('PENDING');
    expect(rec.txHash).toBe('0xabc123');

    // Tick 3: Receipt still pending
    await outbox.processTick();
    expect(outbox.getByEvent('evt_1')[0].status).toBe('PENDING');

    // Tick 4: Receipt confirmed -> CONFIRMED with blockHeight
    confirmReceipt = true;
    await outbox.processTick();
    rec = outbox.getByEvent('evt_1')[0];
    expect(rec.status).toBe('CONFIRMED');
    expect(rec.blockHeight).toBe(5674000);
  });
});
