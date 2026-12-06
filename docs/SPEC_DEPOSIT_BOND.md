# 規格：押金、主辦方保證金、未出席沒收、限價轉售、動態 QR、購票資格

> 版本 1.0（2026-12-06）。補上最初設計（`FairDrop.pdf`）有、但平台還沒做的機制。
> 型別定義的唯一來源：[`packages/shared/src/deposits.ts`](../packages/shared/src/deposits.ts)。合約、後端、前端都以本文件與該檔為準。
> Demo 模式下的 MEC 是模擬帳本，畫面必須標示「Demo 模擬押金」；設定好合約位址與簽名金鑰時，同一組動作會鏡像到 `FairDropEscrow` 合約。

## 0. 先修正：購票必須先有資格（現有缺陷）

目前 `POST /api/orders` 不檢查任何資格，登入的人就能對任何活動下單。改為：

| 檢查 | 失敗時 |
| --- | --- |
| 活動 `requireMeId` 為真時，使用者必須已完成 ME ID 驗證 | 403 `ME_ID_REQUIRED` |
| FASTPASS：此人在該活動的排隊狀態是 `PURCHASE_AVAILABLE` 或 `RESERVED` | 403 `NOT_QUALIFIED` |
| LUCKYDRAW：此人的 participantKey 在中籤名單，或已由候補遞補 | 403 `NOT_QUALIFIED` |
| HYBRID：符合上面任一條 | 403 `NOT_QUALIFIED` |
| 同一 participantKey 在同一票區已成立或待付款的張數 + 本次張數 ≤ `maxPerUser` | 409 `MAX_PER_USER_EXCEEDED` |
| 押金鎖得起來（見 §2） | 409 `INSUFFICIENT_DEMO_BALANCE` |

既有測試若直接建單，改成先取得資格再建單；不得刪除或放寬斷言。

## 1. 活動設定（加入 `settingsHash`，發布後不可改）

`DepositSettings`：`depositAmountMec`（預設 "0"）、`organizerBondMec`（預設 "0"）、`revealDeadline`（抽籤模式；預設 `regClosesAt` + 24 小時）、`noShowPolicy`（`TO_ATTENDEES` / `TO_ORGANIZER`，預設 `TO_ATTENDEES`）、`resalePriceCap`（預設 true）、`qrRotationSec`（預設 30）。

示範資料：
- LuckyDraw 示範活動：押金 50 MEC、保證金 500 MEC、`TO_ATTENDEES`。
- Hybrid 示範活動：押金 50 MEC、保證金 500 MEC。
- FastPass 示範活動：押金 0（展示「押金可關閉」）。

## 2. 參加者押金的生命週期

```
報名抽籤 / 建立訂單 ──► LOCKED
   ├─ 抽籤未中籤（開獎時自動）……………… REFUNDED  NOT_SELECTED
   ├─ 中籤或排到，但沒在期限內付款 ………… REFUNDED  QUALIFICATION_EXPIRED
   ├─ 取消或逾時的待付款訂單 ……………… REFUNDED  ORDER_CANCELLED
   ├─ 票券轉讓給別人（對方鎖自己的押金）… REFUNDED  TRANSFERRED
   ├─ 現場核銷成功 ……………………………… REFUNDED  ATTENDED
   ├─ 主辦方逾時沒開獎（見 §3）………… REFUNDED  MISSING_REVEAL（+ 保證金分潤）
   └─ 活動結束仍未核銷 ……………………… FORFEITED NO_SHOW
```

規則：
- 一個 participantKey 在一個活動只會有**一筆** LOCKED 押金：抽籤報名鎖的押金，中籤後直接沿用到訂單，不重複收。
- 押金與票價分開：票價走既有的模擬付款；押金只在核銷後退回。
- 每筆退款、沒收只能發生一次（防重複退款），重複呼叫回傳同一結果。
- Demo 帳本：每位使用者起始 1000 MEC 模擬餘額；鎖定時扣、退回時加。

## 3. 主辦方保證金與逾時未開獎

- 主辦方在 `POST /api/events/:id/lottery/init`（公布 Seed Commitment）時鎖定保證金。
- 在 `revealDeadline` 前開獎（execute 成功）：保證金立即 `RETURNED`。
- 過了 `revealDeadline` 還沒開獎：**任何人**都能呼叫 `POST /api/events/:id/lottery/cancel-missing-reveal`：
  - 抽籤狀態改為 `CANCELLED_MISSING_REVEAL`，不能再開獎。
  - 所有抽籤押金 `REFUNDED`（`MISSING_REVEAL`）。
  - 保證金 `SLASHED`，平均分給所有報名者，記在各自押金紀錄的 `bonusMec`（除不盡的零頭歸平台，記錄在 summary）。
  - 截止前呼叫：409 `REVEAL_NOT_OVERDUE`。

## 4. 未出席沒收

- 活動日期之後，主辦方呼叫 `POST /api/events/:id/settle-no-shows`；活動日期 + 24 小時後任何人都能呼叫。
- 仍為 LOCKED、且對應票券未核銷的押金 → `FORFEITED`（`NO_SHOW`）。
- `TO_ATTENDEES`：沒收總額平均分給已核銷（`ATTENDED`）的人，記在 `bonusMec`；沒有人出席時歸主辦方。
- `TO_ORGANIZER`：沒收總額歸主辦方。
- 活動日期前呼叫：409 `EVENT_NOT_ENDED`；已結算：409 `ALREADY_SETTLED`（回傳原結果）。

## 5. 限價轉售

- `POST /api/tickets/:id/transfer` 新增選填 `askPriceCents`（預設 0，即贈送）。
- `resalePriceCap` 為真時，`askPriceCents` 不得大於該票面額：409 `PRICE_CAP_EXCEEDED`。
- 接受轉讓時：接收者必須通過 ME ID 檢查（若活動要求）並鎖自己的押金；原持有者的押金 `REFUNDED`（`TRANSFERRED`）。付款本身仍為模擬。

## 6. 動態 QR

- `GET /api/tickets/:id/qr` 回傳 `RotatingQrToken`：簽章內容加入 `issuedAtMs`、`expiresAtMs = issuedAtMs + qrRotationSec × 1000`。
- 核銷時 `nowMs > expiresAtMs + 5000` → 拒絕 `QR_EXPIRED`。截圖轉賣的 QR 過幾十秒就失效。
- 前端票券頁每 `qrRotationSec` 秒自動換新 QR，並顯示倒數。

## 7. API（新增與變更）

| 方法 | 路徑 | 權限 | 說明 |
| --- | --- | --- | --- |
| GET | `/api/events/:id` | 公開 | 回應加上 `DepositSettings` 欄位 |
| POST | `/api/events`（建立） | 主辦方 | 接受 `DepositSettings` 欄位 |
| GET | `/api/events/:id/deposits/summary` | 公開 | `EventDepositSummary` |
| GET | `/api/me/deposits` | 登入 | `MyDepositsResponse` |
| POST | `/api/events/:id/lottery/register` | 登入 | 同時鎖押金；回應加 `deposit` |
| POST | `/api/events/:id/lottery/init` | 主辦方 | 同時鎖保證金；回應加 `bond` |
| POST | `/api/events/:id/lottery/execute` | 主辦方 | 未中籤者押金退回、保證金退回；回應加 `refundedCount` |
| POST | `/api/events/:id/lottery/cancel-missing-reveal` | 任何登入者 | §3 |
| POST | `/api/events/:id/settle-no-shows` | 主辦方；活動後 24h 任何人 | §4，回應 `{ forfeitedCount, forfeitedMec, perAttendeeBonusMec, policy }` |
| POST | `/api/orders` | 登入 | §0 資格檢查；需要時鎖押金；回應加 `deposit` |
| POST | `/api/tickets/:id/transfer` | 票主 | §5 |
| GET | `/api/tickets/:id/qr` | 票主 | §6 |
| POST | `/api/check-in/verify` | 該活動主辦方 | 核銷成功時退押金；回應加 `deposit` |
| POST | `/api/demo/time-travel` | 僅 demo 模式、主辦方 | `{ eventId, to: 'AFTER_REVEAL_DEADLINE' \| 'AFTER_EVENT' }`，示範逾時與活動結束；一般使用者看不到 |

## 8. 合約 `FairDropEscrow`（ME EVM，原生 MEC）

與後端相同的規則，鏈上強制執行，採 pull payment 與 ReentrancyGuard：

- `createEvent(eventId, deposit, revealDeadline, eventEnd, policy)`：`payable`，`msg.value` 為保證金，`msg.sender` 為主辦方。
- `register(eventId, nullifier, expiry, attesterSig)`：`payable`，`msg.value == deposit`；EIP-712 簽章由平台的 Attester 簽出，內容為 `(eventId, nullifier, account, expiry)`；同一 `nullifier`（活動專屬的 ME ID 去識別值）只能報名一次。
- `setWinners(eventId, nullifiers[])`（主辦方或 OPERATOR，可分批）、`finalizeResults(eventId)`：必須在 `revealDeadline` 前；完成即退回保證金。
- `claimRefund(eventId, nullifier)`：未中籤者在結果公布後、或活動被取消後自行領回。
- `checkIn(eventId, nullifier)`：OPERATOR；中籤者押金退回。
- `cancelMissingReveal(eventId)`：任何人，`revealDeadline` 後且未公布結果；保證金按報名人數平分，報名者用 `claimRefund` 一併領回。
- `settleNoShows(eventId)`：任何人，`eventEnd` 後；依 `policy` 送給主辦方或由出席者 `claimAttendeeBonus` 平分。
- 每個狀態轉換都發 event；不存任何個資，只存 `bytes32`。
- 編譯：Solidity 0.8.x、`evmVersion: paris`（ME EVM 不支援 Shanghai 之後的 opcode）。

## 9. 前端

- 活動頁：清楚列出押金金額、何時退回、沒到會怎樣、保證金與開獎期限、轉售上限。用一張「押金時間軸」說明，不用術語。
- 抽籤報名、購票確認：明確顯示「將鎖定 50 MEC 押金（Demo 模擬）」與目前餘額。
- 被拒絕時顯示原因與下一步（例如 `NOT_QUALIFIED`：「先排隊或等抽籤結果」）。
- 我的票券：動態 QR 加倒數；押金狀態。
- 新頁 `/my/deposits`：押金與餘額列表。
- 主辦方活動管理頁：保證金狀態、開獎期限倒數、「結算未出席」按鈕；`demo` 模式下有時間快轉。
- 公開驗證頁：顯示保證金是否已退回或被沒收、押金統計。
