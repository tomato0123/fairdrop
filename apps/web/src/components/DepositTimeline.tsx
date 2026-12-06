import type { DepositSettings, EventDepositSummary } from '@fairdrop/shared';
import { Ball, Stamp } from '@/components/ui';
import { BOND_STATUS, NO_SHOW_POLICY_TEXT, hasBond, hasDeposit, mec } from '@/lib/deposits';
import { formatEventDate } from '@/lib/ticket-summary';

/**
 * Explains, in order, what happens to the participant's deposit — no jargon.
 * Also lists the organizer bond + reveal deadline (lottery modes), the resale cap and QR rotation.
 */
export function DepositTimeline({
  settings,
  mode,
  eventDate,
  allowTransfer,
  summary,
}: {
  settings: DepositSettings;
  mode: 'FASTPASS' | 'HYBRID' | 'LUCKYDRAW';
  eventDate: string;
  allowTransfer: boolean;
  summary?: EventDepositSummary | null;
}) {
  const deposit = mec(settings.depositAmountMec);
  const lotteryMode = mode !== 'FASTPASS';
  const steps: Array<{ c: 'ink' | 'green' | 'red'; when: string; what: React.ReactNode }> = [];

  if (hasDeposit(settings)) {
    steps.push({
      c: 'ink',
      when: lotteryMode ? '報名抽籤或下單時' : '下單時',
      what: (
        <>
          鎖定 <strong className="num text-[1.1rem]">{deposit}</strong> 押金。押金和票價分開，不會拿去付票錢；一個人在這場活動只會鎖一筆。
        </>
      ),
    });
    if (lotteryMode) {
      steps.push({ c: 'green', when: '開獎時', what: '沒有中籤，押金自動全部退回。' });
    }
    steps.push({
      c: 'green',
      when: `活動當天 ${formatEventDate(eventDate)}`,
      what: '入場掃 QR Code 核銷後，押金退回。票轉讓給別人時，你的押金也會退回。',
    });
    steps.push({
      c: 'red',
      when: '活動結束仍沒入場',
      what: <>押金沒收，{NO_SHOW_POLICY_TEXT[settings.noShowPolicy]}。這是讓囤票不划算的關鍵。</>,
    });
  }

  return (
    <section className="sheet space-y-6 p-5 sm:p-6" aria-labelledby="deposit-rules" data-testid="deposit-timeline">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="deposit-rules" className="t-title text-xl">
          押金與公平規則
        </h2>
        <span className="tag" data-tone="warn">
          Demo 模擬押金
        </span>
      </div>

      {hasDeposit(settings) ? (
        <ol className="relative space-y-5">
          <span className="absolute bottom-4 left-[0.85rem] top-4 border-l-2 border-dashed border-rule" aria-hidden />
          {steps.map((s, i) => (
            <li key={i} className="relative flex gap-4">
              <Ball n={i + 1} c={s.c} size="sm" className="relative" />
              <div className="min-w-0">
                <div className="text-[0.875rem] font-semibold text-ink-soft">{s.when}</div>
                <div className="text-ink">{s.what}</div>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-ink">這場活動不收押金，購票後直接入場即可。</p>
      )}

      <dl className="grid gap-4 border-t border-rule-soft pt-5 sm:grid-cols-2">
        {lotteryMode && hasBond(settings) && (
          <div className="sm:col-span-2">
            <dt className="text-[0.875rem] font-semibold text-ink-soft">主辦方保證金</dt>
            <dd className="mt-0.5 text-ink">
              主辦方已押 <strong className="num text-[1.1rem]">{mec(settings.organizerBondMec)}</strong>，
              {settings.revealDeadline ? (
                <>
                  必須在 <strong>{formatEventDate(settings.revealDeadline)}</strong> 前公開開獎。
                </>
              ) : (
                '必須在期限內公開開獎。'
              )}
              沒有準時開獎，抽籤取消、所有押金退回，保證金平分給報名的人。
              {summary?.bond && (
                <span className="mt-2 block">
                  <Stamp tone={BOND_STATUS[summary.bond.status].tone}>
                    {BOND_STATUS[summary.bond.status].text}
                  </Stamp>
                </span>
              )}
            </dd>
          </div>
        )}
        <div>
          <dt className="text-[0.875rem] font-semibold text-ink-soft">轉讓</dt>
          <dd className="mt-0.5 text-ink">
            {!allowTransfer
              ? '這場活動不能轉讓。'
              : settings.resalePriceCap
                ? '可以在平台上轉讓，價格不能高於票面價。'
                : '可以在平台上轉讓。'}
          </dd>
        </div>
        <div>
          <dt className="text-[0.875rem] font-semibold text-ink-soft">入場 QR Code</dt>
          <dd className="mt-0.5 text-ink">每 {settings.qrRotationSec} 秒自動換新，截圖或轉傳的舊碼無法入場。</dd>
        </div>
      </dl>
    </section>
  );
}
