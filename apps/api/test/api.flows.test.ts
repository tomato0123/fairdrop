import crypto from 'node:crypto';
import {
  DRAND_QUICKNET_CHAIN_HASH,
  drandRoundMessage,
  type DrandBeaconRecord,
} from '@fairdrop/lottery';
import { bls12_381 } from '@noble/curves/bls12-381';
import { Wallet } from 'ethers';
import { describe, expect, it } from 'vitest';
import { loadApiConfig } from '../src/config.js';
import { buildServer } from '../src/server.js';
import { verifiedMeIdAdapter } from './helpers.js';

function signedBeacon(round: number): DrandBeaconRecord {
  const privKey = bls12_381.utils.randomPrivateKey();
  const pubKey = bls12_381.getPublicKey(privKey);
  const sig = bls12_381.sign(drandRoundMessage(round), privKey);
  return {
    name: 'drand-quicknet-test',
    chainHash: DRAND_QUICKNET_CHAIN_HASH,
    publicKeyHex: Buffer.from(pubKey).toString('hex'),
    round,
    randomness: crypto.createHash('sha256').update(sig).digest('hex'),
    signature: Buffer.from(sig).toString('hex'),
  };
}

describe('End-to-End API Flows: FastPass, LuckyDraw, Mock Payment, QR Check-in, Blockchain Status', () => {
  async function loginUser(app: Awaited<ReturnType<typeof buildServer>>) {
    const wallet = Wallet.createRandom();
    const n = await app.inject({
      method: 'POST',
      url: '/api/auth/nonce',
      payload: { address: wallet.address },
    });
    const { nonce, message } = n.json();
    const sig = await wallet.signMessage(message);
    const v = await app.inject({
      method: 'POST',
      url: '/api/auth/verify-signature',
      payload: { address: wallet.address, nonce, signature: sig },
    });
    return String(v.headers['set-cookie']).split(';')[0];
  }

  it('completes Event -> FastPass Queue -> Order -> Mock Payment -> QR Check-in & LuckyDraw Bundle + Proof API', async () => {
    // The buyer holds a verified ME ID (the event requires one by default); the server stays in sdk mode.
    const app = await buildServer({
      config: loadApiConfig({ NODE_ENV: 'test' }),
      identityAdapter: verifiedMeIdAdapter(),
    });
    const cookie = await loginUser(app);

    // 1. Create & publish FastPass event
    const evRes = await app.inject({
      method: 'POST',
      url: '/api/events',
      headers: { cookie },
      payload: {
        title: 'FAIRDROP LIVE 2026',
        description: 'E2E API Flow',
        venue: 'Taipei Dome',
        eventDate: '2026-12-25T12:00:00Z',
        allocationMode: 'FASTPASS',
        ticketTypes: [
          {
            name: 'VIP',
            price: '3800',
            totalQuantity: 10,
            maxPerUser: 2,
            fastPassQuota: 10,
            lotteryQuota: 0,
          },
        ],
      },
    });
    expect(evRes.statusCode).toBe(201);
    const eventId = evRes.json().id;

    await app.inject({ method: 'POST', url: `/api/events/${eventId}/publish`, headers: { cookie } });

    // 2. Join FastPass queue
    const qRes = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/queue`,
      headers: { cookie, 'idempotency-key': 'q-idem-1' },
      payload: { quantity: 1 },
    });
    expect(qRes.statusCode).toBe(200);
    expect(qRes.json().record.status).toBe('RESERVED');

    // 3. Create order & settle Mock Payment
    const ordRes = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie },
      payload: { eventId, ticketTypeId: evRes.json().ticketTypes[0].id, quantity: 1, unitPriceCents: 380000 },
    });
    expect(ordRes.statusCode).toBe(201);
    const orderId = ordRes.json().id;

    const payRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${orderId}/mock-payment`,
      headers: { cookie },
      payload: { outcome: 'SUCCESS' },
    });
    expect(payRes.statusCode).toBe(200);
    const ticketId = payRes.json().tickets[0].id;

    // 4. Generate QR & verify check-in once (2nd scan -> ALREADY_CHECKED_IN)
    const qrRes = await app.inject({
      method: 'GET',
      url: `/api/tickets/${ticketId}/qr`,
      headers: { cookie },
    });
    expect(qrRes.statusCode).toBe(200);
    const qr = qrRes.json();

    // A logged-in user who is not the organizer cannot scan tickets or run the lottery
    const stranger = await loginUser(app);
    const strangerScan = await app.inject({
      method: 'POST',
      url: '/api/check-in/verify',
      headers: { cookie: stranger },
      payload: { qr, scannerEventId: eventId, scannerId: 'gate_X' },
    });
    expect(strangerScan.statusCode).toBe(403);
    const strangerInit = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/init`,
      headers: { cookie: stranger },
      payload: { secretSeed: 'stranger_secret_seed_123456', winnerQuota: 1, waitlistQuota: 0, expectedBeaconRound: 1 },
    });
    expect(strangerInit.statusCode).toBe(403);

    const scan1 = await app.inject({
      method: 'POST',
      url: '/api/check-in/verify',
      headers: { cookie },
      payload: { qr, scannerEventId: eventId, scannerId: 'gate_A' },
    });
    expect(scan1.json().ok).toBe(true);
    expect(scan1.json().result).toBe('CHECKED_IN');

    const scan2 = await app.inject({
      method: 'POST',
      url: '/api/check-in/verify',
      headers: { cookie },
      payload: { qr, scannerEventId: eventId, scannerId: 'gate_A' },
    });
    expect(scan2.json().ok).toBe(false);
    expect(scan2.json().result).toBe('ALREADY_CHECKED_IN');

    // 5. LuckyDraw API flow: init -> register -> lock -> execute -> verify-bundle -> proof
    const secretSeed = 'e2e_lottery_secret_seed_123456789';
    const round = 777777;
    await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/init`,
      headers: { cookie },
      payload: { secretSeed, winnerQuota: 1, waitlistQuota: 1, expectedBeaconRound: round },
    });
    const reInit = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/init`,
      headers: { cookie },
      payload: { secretSeed: 'another_secret_seed_attempt_42', winnerQuota: 1, waitlistQuota: 1, expectedBeaconRound: round },
    });
    expect(reInit.statusCode).toBe(409);
    const regRes = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/register`,
      headers: { cookie },
    });
    expect(regRes.statusCode).toBe(201);
    const participantKey = regRes.json().participantKey;

    const lotStatus = await app.inject({
      method: 'GET',
      url: `/api/events/${eventId}/lottery`,
      headers: { cookie },
    });
    expect(lotStatus.statusCode).toBe(200);
    expect(lotStatus.json().myRegistered).toBe(true);
    expect(lotStatus.json().myParticipantKey).toBe(participantKey);

    await app.inject({ method: 'POST', url: `/api/events/${eventId}/lottery/lock`, headers: { cookie } });

    const execRes = await app.inject({
      method: 'POST',
      url: `/api/events/${eventId}/lottery/execute`,
      headers: { cookie },
      payload: { revealedSeed: secretSeed, beacon: signedBeacon(round) },
    });
    expect(execRes.statusCode).toBe(200);
    expect(execRes.json().status).toBe('COMPLETED');

    const proofRes = await app.inject({
      method: 'GET',
      url: `/api/events/${eventId}/lottery/proof/${participantKey}`,
    });
    expect(proofRes.statusCode).toBe(200);
    expect(proofRes.json().root).toBe(execRes.json().participantMerkleRoot);

    // 6. Blockchain network status explicitly discloses Gate C live deployment
    const netRes = await app.inject({ method: 'GET', url: '/api/blockchain/network-status' });
    expect(netRes.statusCode).toBe(200);
    expect(netRes.json().realDeploymentCompleted).toBe(true);
    expect(netRes.json().registryContractAddress).toBe('0x1cAEFe5258c8beECC2a04f264d24Ad27ae9366AB');

    // 7. Notifications, Orders & Tickets list, Admin Overview, and Demo Login guard
    const ordList = await app.inject({ method: 'GET', url: '/api/orders', headers: { cookie } });
    expect(ordList.statusCode).toBe(200);
    expect(ordList.json().items.length).toBe(1);

    const tktList = await app.inject({ method: 'GET', url: '/api/tickets', headers: { cookie } });
    expect(tktList.statusCode).toBe(200);
    expect(tktList.json().items.length).toBe(1);

    const notifRes = await app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie } });
    expect(notifRes.statusCode).toBe(200);
    expect(notifRes.json().items.length).toBeGreaterThanOrEqual(4);

    const adminAnon = await app.inject({ method: 'GET', url: '/api/admin/overview' });
    expect(adminAnon.statusCode).toBe(401);
    const adminRes = await app.inject({ method: 'GET', url: '/api/admin/overview', headers: { cookie } });
    expect(adminRes.statusCode).toBe(200);
    expect(adminRes.json().gateCDeployed).toBe(true);

    const demoDisabled = await app.inject({ method: 'POST', url: '/api/auth/demo-login', payload: {} });
    expect(demoDisabled.statusCode).toBe(403);

    await app.close();
  });

  it('supports 2-user official transfer by wallet address, old QR invalidation, and demo-login when ME_ID_MODE=demo', async () => {
    const app = await buildServer({
      config: loadApiConfig({ NODE_ENV: 'test', ME_ID_MODE: 'demo' }),
    });

    const aliceLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/demo-login',
      payload: { persona: 'alice' },
    });
    expect(aliceLogin.statusCode).toBe(200);
    expect(aliceLogin.json().isDemo).toBe(true);
    const aliceCookie = String(aliceLogin.headers['set-cookie']).split(';')[0];

    const bobLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/demo-login',
      payload: { persona: 'bob' },
    });
    const bobAddress = bobLogin.json().user.address;
    const bobCookie = String(bobLogin.headers['set-cookie']).split(';')[0];

    // Orders need a real event and a purchase qualification (SPEC §0): Alice runs a small FastPass
    // event (so she may also scan at its gate) and takes a queue slot before ordering.
    async function qualifiedEvent(title: string) {
      const ev = await app.inject({
        method: 'POST',
        url: '/api/events',
        headers: { cookie: aliceCookie },
        payload: {
          title,
          description: 'transfer / refund flow',
          venue: 'Demo Hall',
          eventDate: '2026-12-25T12:00:00Z',
          allocationMode: 'FASTPASS',
          ticketTypes: [
            { name: 'GA', price: '10', totalQuantity: 5, maxPerUser: 1, fastPassQuota: 5, lotteryQuota: 0 },
          ],
        },
      });
      expect(ev.statusCode).toBe(201);
      const eventId = ev.json().id as string;
      await app.inject({ method: 'POST', url: `/api/events/${eventId}/publish`, headers: { cookie: aliceCookie } });
      const q = await app.inject({
        method: 'POST',
        url: `/api/events/${eventId}/queue`,
        headers: { cookie: aliceCookie },
        payload: { quantity: 1 },
      });
      expect(q.json().record.status).toBe('RESERVED');
      return { eventId, ticketTypeId: ev.json().ticketTypes[0].id as string };
    }
    const txEvent = await qualifiedEvent('Transfer Test Event');

    // Alice buys a ticket
    const ordRes = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie: aliceCookie },
      payload: { eventId: txEvent.eventId, ticketTypeId: txEvent.ticketTypeId, quantity: 1, unitPriceCents: 1000 },
    });
    expect(ordRes.statusCode).toBe(201);
    const payRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${ordRes.json().id}/mock-payment`,
      headers: { cookie: aliceCookie },
      payload: { outcome: 'SUCCESS' },
    });
    const ticketId = payRes.json().tickets[0].id;
    const aliceQr = (
      await app.inject({ method: 'GET', url: `/api/tickets/${ticketId}/qr`, headers: { cookie: aliceCookie } })
    ).json();

    // Alice requests transfer to Bob by wallet address
    const trReq = await app.inject({
      method: 'POST',
      url: `/api/tickets/${ticketId}/transfer`,
      headers: { cookie: aliceCookie },
      payload: { toAddress: bobAddress },
    });
    expect(trReq.statusCode).toBe(200);
    const transferId = trReq.json().id;

    // Bob accepts transfer
    const trAccept = await app.inject({
      method: 'POST',
      url: `/api/transfers/${transferId}/accept`,
      headers: { cookie: bobCookie },
      payload: {},
    });
    expect(trAccept.statusCode).toBe(200);
    expect(trAccept.json().ticket.tokenVersion).toBe(2);

    // Alice's old QR is rejected
    const staleCheck = await app.inject({
      method: 'POST',
      url: '/api/check-in/verify',
      headers: { cookie: aliceCookie },
      payload: { qr: aliceQr, scannerEventId: txEvent.eventId, scannerId: 'gate_1' },
    });
    expect(staleCheck.json().ok).toBe(false);
    expect(staleCheck.json().result).toBe('STALE_TRANSFERRED_TOKEN');

    const refundEvent = await qualifiedEvent('Refund Test Event');
    const aliceOrd2 = await app.inject({
      method: 'POST',
      url: '/api/orders',
      headers: { cookie: aliceCookie },
      payload: { eventId: refundEvent.eventId, ticketTypeId: refundEvent.ticketTypeId, quantity: 1, unitPriceCents: 1000 },
    });
    expect(aliceOrd2.statusCode).toBe(201);
    const bobIdorAttempt = await app.inject({
      method: 'POST',
      url: `/api/orders/${aliceOrd2.json().id}/mock-payment`,
      headers: { cookie: bobCookie },
      payload: { outcome: 'SUCCESS' },
    });
    expect(bobIdorAttempt.statusCode).toBeGreaterThanOrEqual(400);

    await app.inject({
      method: 'POST',
      url: `/api/orders/${aliceOrd2.json().id}/mock-payment`,
      headers: { cookie: aliceCookie },
      payload: { outcome: 'SUCCESS' },
    });
    const refundRes = await app.inject({
      method: 'POST',
      url: `/api/orders/${aliceOrd2.json().id}/mock-refund`,
      headers: { cookie: aliceCookie },
      payload: {},
    });
    expect(refundRes.statusCode).toBe(200);
    expect(refundRes.json().status).toBe('REFUNDED');

    await app.close();
  });
});
