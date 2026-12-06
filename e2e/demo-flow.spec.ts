import { expect, test, type Browser, type Page } from '@playwright/test';

/**
 * Demo flow in the browser, three people in separate sessions:
 *   organizer creates a LuckyDraw event (deposit 50 MEC, bond 500 MEC) and publishes the seed commitment
 *   -> Alice and Bob register (deposit locked) -> organizer locks the list and draws (both win)
 *   -> both pick a seat and pay -> Alice shows her rotating QR and the organizer checks her in
 *   -> demo time travel to after the event -> organizer settles: Bob's deposit is forfeited to Alice.
 *
 * With UPDATE_SCREENSHOTS=1 the screenshots are written to docs/screenshots/ (used by README and slides).
 */

// Unique per run: the API keeps earlier runs' events, tickets and deposits in memory.
const TITLE = `押金與保證金示範場 ${new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Taipei' })}`;

const SHOT_DIR = process.env.UPDATE_SCREENSHOTS === '1' ? 'docs/screenshots' : 'test-results/screenshots';

async function shot(page: Page, name: string, opts: { fullPage?: boolean } = {}) {
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${SHOT_DIR}/${name}.png`, fullPage: opts.fullPage ?? false });
}

/** datetime-local value in Asia/Taipei, `days` from now. */
function localInput(days: number): string {
  return new Date(Date.now() + days * 86_400_000)
    .toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' })
    .slice(0, 16)
    .replace(' ', 'T');
}

async function demoLogin(browser: Browser, persona: 'alice' | 'bob' | 'organizer'): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/my/profile');
  await page.getByTestId(`login-${persona}`).click();
  await expect(page.getByTestId('logout')).toBeVisible();
  return page;
}

async function buyFirstFreeSeat(page: Page, eventId: string, screenshots: boolean) {
  await page.goto(`/events/${eventId}`);
  await page.getByTestId('lottery-buy').click();
  await expect(page).toHaveURL(new RegExp(`/events/${eventId}/buy`));
  await expect(page.getByTestId('buy-lottery-win')).toBeVisible();
  await page.getByTestId('zone-option').first().click();
  await expect(page.getByTestId('buy-step-seats')).toBeVisible();
  await page.locator('[data-seat-status="AVAILABLE"]').first().click();
  if (screenshots) await shot(page, 'buy-seats');
  await page.getByTestId('seats-confirm').click();
  await expect(page.getByTestId('buy-step-confirm')).toBeVisible();
  if (screenshots) await shot(page, 'buy-confirm');
  await page.getByTestId('pay-confirm').click();
  await expect(page.getByTestId('buy-step-done')).toBeVisible();
}

test('LuckyDraw with deposit and bond: register, draw, buy, rotating-QR check-in, no-show settlement', async ({
  browser,
}) => {
  const organizer = await demoLogin(browser, 'organizer');
  const alice = await demoLogin(browser, 'alice');
  const bob = await demoLogin(browser, 'bob');

  // 1. Organizer creates the event.
  await organizer.goto('/organizer/events/create');
  await organizer.getByTestId('create-mode-LUCKYDRAW').check({ force: true });
  await organizer.locator('#c-title').fill(TITLE);
  await organizer.locator('#c-venue').fill('Demo Hall');
  await organizer.locator('#c-date').fill(localInput(10));
  await organizer.locator('#c-price').fill('1200');
  await organizer.locator('#c-total').fill('2');
  await organizer.locator('#c-max').fill('1');
  await organizer.getByTestId('create-deposit').fill('50');
  await organizer.getByTestId('create-bond').fill('500');
  await organizer.getByTestId('create-reveal-deadline').fill(localInput(3));
  await organizer.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await organizer.getByTestId('create-bond').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await shot(organizer, 'organizer-create');
  await organizer.getByTestId('create-submit').click();
  await expect(organizer).toHaveURL(/\/organizer\/events\/[0-9a-f-]{36}$/);
  const eventId = organizer.url().split('/').pop()!;

  // 2. Seed commitment + bond.
  await organizer.locator('#seed').fill('e2e_demo_secret_seed_2026_fairdrop');
  await organizer.locator('#wq').fill('2');
  await organizer.locator('#wl').fill('0');
  await organizer.getByTestId('lottery-init').click();
  await expect(organizer.getByText('已公布抽籤承諾')).toBeVisible();
  await expect(organizer.getByTestId('bond-panel')).toContainText('500');

  // 3. Alice and Bob register; each locks a 50 MEC deposit.
  for (const [page, name] of [
    [alice, 'alice'],
    [bob, 'bob'],
  ] as const) {
    await page.goto(`/events/${eventId}`);
    await expect(page.getByTestId('lottery-deposit-notice')).toContainText('50');
    await page.getByTestId('lottery-register').click();
    await expect(page.getByTestId('lottery-registered')).toBeVisible();
    if (name === 'alice') await shot(page, 'event-detail');
  }

  // 4. Lock the list and draw.
  await organizer.reload();
  await organizer.getByTestId('lottery-lock').click();
  await expect(organizer.getByText('已鎖定 2 位報名者')).toBeVisible();
  await organizer.getByTestId('lottery-execute').click();
  await expect(organizer.getByText('開獎完成，2 人中籤')).toBeVisible();

  // 5. Public verification page.
  await alice.goto(`/verify/lottery/${eventId}`);
  await expect(alice.getByTestId('verify-my-result')).toBeVisible();
  await shot(alice, 'lottery-verify');

  // 6. Both winners pick a seat and pay (the lottery deposit is reused, not charged again).
  await buyFirstFreeSeat(alice, eventId, true);
  await buyFirstFreeSeat(bob, eventId, false);

  // 7. Alice shows her rotating QR; the organizer scans it.
  await alice.goto('/my/tickets');
  const card = alice.getByTestId('ticket-card').filter({ hasText: TITLE });
  await card.getByTestId('ticket-show-qr').click();
  const qr = card.getByTestId('ticket-qr');
  await expect(qr).toHaveAttribute('data-qr-payload', /ticketId/);
  await shot(alice, 'ticket-qr');
  const payload = (await qr.getAttribute('data-qr-payload'))!;

  await organizer.reload();
  await organizer.getByTestId('checkin-input').fill(payload);
  await organizer.getByTestId('checkin-submit').click();
  await expect(organizer.getByTestId('checkin-result')).toHaveAttribute('data-ok', 'true');

  // 8. Jump past the event and settle no-shows: Bob forfeits 50 MEC, shared with Alice who attended.
  await organizer.getByTestId('time-travel-event').click();
  await expect(organizer.getByText(/快轉|模擬時間/).first()).toBeVisible();
  await organizer.getByTestId('settle-no-shows').click();
  const settle = organizer.getByTestId('settle-result');
  await expect(settle).toBeVisible();
  await expect(settle).toContainText('50');
  await organizer.getByTestId('deposit-panel').scrollIntoViewIfNeeded();
  await shot(organizer, 'organizer-manage');

  // 9. Alice's deposit page: refunded at check-in plus the no-show bonus.
  await alice.goto('/my/deposits');
  const aliceRecord = alice.getByTestId('deposit-record').filter({ hasText: TITLE });
  await expect(aliceRecord).toHaveAttribute('data-status', 'REFUNDED');
  await shot(alice, 'deposits');

  await bob.goto('/my/deposits');
  await expect(bob.getByTestId('deposit-record').filter({ hasText: TITLE })).toHaveAttribute(
    'data-status',
    'FORFEITED'
  );
});
