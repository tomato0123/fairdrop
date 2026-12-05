# FairDrop — 讓搶票公平、而且可以被檢查的售票平台

> *Fair Chances. Verifiable Results.*（公平參與，結果可驗證）

**給誰用**：舉辦演唱會與熱門活動的主辦方，以及想公平搶到票的參加者。
**解決什麼**：一人開多帳號搶票、開賣當機甚至同一張票賣給多人、號稱抽籤卻只能相信主辦方。FairDrop 用 Meta Earth ME ID 確認一人一次資格，用後端逐一扣庫存避免超賣，並讓抽籤結果公開、任何人都能自己重算驗證。

## 畫面

| 活動頁：時間、票區、名額規則公開 | 購票第 3 步：選座位（上方是五步驟進度條） |
|---|---|
| ![活動頁](./docs/screenshots/event-detail.png) | ![選座位](./docs/screenshots/buy-seats.png) |

| 購票第 4 步：確認訂單，座位保留倒數 | 我的票券：座位資訊與入場 QR Code |
|---|---|
| ![確認付款](./docs/screenshots/buy-confirm.png) | ![票券與 QR](./docs/screenshots/ticket-qr.png) |

| 公開抽籤驗證：點「查 Proof」直接看是否在名單、是否中籤 | 主辦方後台：建立活動並鎖定 `settingsHash` |
|---|---|
| ![抽籤驗證](./docs/screenshots/lottery-verify.png) | ![主辦方建立活動](./docs/screenshots/organizer-create.png) |

以上為本機 Demo 畫面，付款與場館座位圖皆為示範用。

## 為什麼做，以及取捨

演唱會開賣時，搶票的公平性只能靠相信平台。FairDrop 想做到的是：規則在購買前公開，結果事後可以檢查。

三個關鍵決策：

1. **抽籤用 Commit-Reveal 加 drand，不用鏈上隨機數。** 向官方查詢時，Meta Earth 沒有確認提供 VRF 或隨機數預言機（見 [`docs/ME_OFFICIAL_QUESTIONS.md`](./docs/ME_OFFICIAL_QUESTIONS.md)）。所以改為主辦方先封存秘密值、再混入公開的 drand 隨機數，任何人都能離線重算。代價是多依賴一個外部隨機信標。
2. **庫存與排隊由後端原子處理，鏈上只存證明。** 搶票要的是高併發與即時回應，不適合把每一筆扣庫存都放在鏈上，因此名額扣除、訂單與核銷都在後端完成，合約只記錄雜湊與去識別化的 nullifier，不放任何個資。代價是平台後端仍是庫存的權威來源，公平性靠公開證明來檢查，而不是靠鏈本身強制。
3. **三種分配模式共用同一套身分與票券。** FastPass（先到先得）、LuckyDraw（公開抽籤）、Hybrid（雙池混合）由主辦方選擇，Hybrid 的兩個名額池有不變量檢查，逾時未付款的名額會回流。

購票畫面刻意做得跟一般售票網站一樣，一步一頁：購票須知 → 選擇票區 → 選擇座位 → 確認付款 → 完成。我們**不放驗證碼**：驗證碼要擋的是一人多帳號與腳本，這件事已由 ME ID 一人一次與後端排隊處理，再加驗證碼只會拖慢真人。排隊進入待機等候室時只顯示排隊狀態與提示，不顯示排隊序號或假的進度條。

## 3 分鐘跑起來

**前置條件**：Node.js（本機以 v24 測試）、npm、Git、PowerShell。執行前後端本身預設使用記憶體儲存、**不需先裝 PostgreSQL**；若要連資料庫整合測試一起跑，再啟用本機 PostgreSQL。

```powershell
# 1. 建置官方 SDK（尚未發布到 npm，需從 GitHub 取得）
git clone https://github.com/openmetaearth/meta-earth-js-sdk.git vendor/meta-earth-js-sdk
npm.cmd install --legacy-peer-deps --prefix vendor/meta-earth-js-sdk
npm.cmd run build --prefix vendor/meta-earth-js-sdk

# 2. 安裝依賴並複製環境變數範本
npm.cmd install
Copy-Item .env.example .env
```

編輯 `.env`：把 `SESSION_SECRET`、`QUEUE_HMAC_SECRET`、`QR_HMAC_SECRET`、`PARTICIPANT_HMAC_SECRET` 各填入至少 16 字元的隨機字串，並設定 `ME_ID_MODE=demo`（不需要真實 ME ID 就能體驗完整流程）。

> **PostgreSQL 測試切換**：`.env.example` 預設填有本機 `DATABASE_URL`。若本機**沒有啟動 PostgreSQL**，請把 `.env` 中的 `DATABASE_URL=` 清空（`npm.cmd test` 會自動略過 DB 整合測試，仍可通過其餘測試）；若本機**已啟動 PostgreSQL**，可保留 `DATABASE_URL` 並先執行 `npx.cmd prisma migrate deploy` 以跑滿全部 17 個測試檔（40 項測試）。

```powershell
# 3. 啟動後端 API（http://localhost:4000），首次啟動會自動建立 3 場示範活動
npx.cmd tsx apps/api/src/server.ts
```

```powershell
# 4. 另開一個終端機，啟動前端（http://localhost:3000）
npm.cmd --workspace @fairdrop/web run dev
```

開啟 `http://localhost:3000`，到「我的帳戶」使用 **Demo 快速登入**，可選 `alice`、`bob`（一般參與者）或 `organizer`（主辦方；3 場示範活動都屬於這個帳號）。

```powershell
# 驗證：前後端型別檢查與全部測試
npm.cmd run typecheck
npm.cmd run typecheck --prefix apps/web
npm.cmd test
```

### 一次完整體驗

1. 以 `alice` 登入，進入「FAIRDROP LIVE 2026」，按「立即購票」。
2. 在購票頁依序：勾選購票須知 → 選票區 → 點選座位 → 確認付款（模擬，不會扣款）。
3. 到「我的票券」打開 QR Code，按「複製 QR 內容」。
4. 以 `organizer` 登入，進活動管理頁的「現場驗票」貼上並驗票；同一張再驗一次會被拒絕。
5. 抽籤場次：主辦方在同一頁鎖定名單並開獎（示範活動可按「載入示範 Seed」揭露預先承諾的秘密值）。
6. 開啟 `/verify/lottery/<活動ID>`，點「查 Proof」看結果，或下載公開資料用 CLI 重算：

```powershell
npx.cmd tsx cli/fairdrop-verify.ts poc/lottery/sample-public-bundle.json
```

**展示斷線、逾時等例外情況**：在 `demo` 模式下，把購票頁網址加上 `?demo=1`（例如 `/events/<活動ID>/buy?demo=1`），右下角會出現「Demo 工具」，可以進入排隊等候室、模擬斷線與重新連線、生成搶票人潮、模擬付款失敗、快轉付款逾時。一般使用者看不到這個面板。

### 環境變數

| 變數 | 說明 |
|---|---|
| 四組 `*_SECRET` | 後端密鑰，各至少 16 字元，不可提交 |
| `ME_ID_MODE` | `sdk`（預設，真實 ME ID）或 `demo`（快速登入示範帳號） |
| `DATABASE_URL` | PostgreSQL 連線字串；不測 DB 時可留空略過 |
| `PORT`、`WEB_ORIGIN` | API 埠號（預設 4000）與前端網址（預設 `http://localhost:3000`） |
| `NEXT_PUBLIC_API_URL` | 前端選填，呼叫的 API 位址（`.env.example` 未列，預設 `http://localhost:4000`） |
| `ME_EVM_RPC_URL`、`ME_EVM_CHAIN_ID` | ME EVM Testnet 連線資訊，已有預設值 |
| `ME_PROOF_REGISTRY_ADDRESS`、`ME_TICKET721_ADDRESS` | 已部署之測試網合約位址，程式內已有預設值 |
| `ATTESTER_PRIVATE_KEY` | 選填，EIP-712 資格簽章私鑰（未填時 `/admin` 顯示待設定） |
| `ME_TEST_DEPLOYER_PRIVATE_KEY` | 僅在自行重新部署合約時需要，請勿提交 |

## 架構與目錄導覽

**核心資料流**：瀏覽器 → `apps/web`（Next.js）→ `apps/api`（Fastify）→ 核心套件（身分、分配、抽籤、票券）。需要公開證明時，API 會把摘要寫入 Outbox 佇列；合約已由離線腳本完成 ME EVM Testnet 部署與單筆 `registerEvent` 實鏈驗證，執行期 API 目前仍以模擬 Outbox 運作（尚未接上自動簽名廣播）。

| 想找什麼 | 位置 |
|---|---|
| 身分驗證與 ME ID（`0x` ↔ `me1`、活動專屬識別碼、demo 模式） | [`packages/me-sdk-adapter`](./packages/me-sdk-adapter) |
| 排隊、防超賣、Hybrid 雙池與回流 | [`packages/allocation`](./packages/allocation) |
| 抽籤（Commit-Reveal、drand 驗證、Merkle Tree） | [`packages/lottery`](./packages/lottery)、驗算 CLI [`cli/fairdrop-verify.ts`](./cli/fairdrop-verify.ts) |
| 訂單、模擬付款、QR 核銷、官方轉讓 | [`packages/ticketing`](./packages/ticketing) |
| 場館選位與逾時釋出 | [`apps/api/src/services/venue-seats.ts`](./apps/api/src/services/venue-seats.ts)、[`expiry-sweeper.ts`](./apps/api/src/services/expiry-sweeper.ts) |
| 路由（登入、活動、排隊、訂單、抽籤、區塊鏈） | [`apps/api/src/routes`](./apps/api/src/routes) |
| 頁面與分步驟購票元件 | [`apps/web/src/app`](./apps/web/src/app)、[`PurchaseWizard.tsx`](./apps/web/src/components/PurchaseWizard.tsx) |
| 智能合約 | [`contracts/`](./contracts)（`FairDropProofRegistry`、`FairDropTicket721`） |
| 規格與技術驗證報告 | [`docs/FairDrop_PRD_v2.1.md`](./docs/FairDrop_PRD_v2.1.md)、[`docs/ME_TECH_VERIFICATION_REPORT.md`](./docs/ME_TECH_VERIFICATION_REPORT.md) |

## 目前進度與已知限制

**已完成並驗證**

- 型別檢查無錯誤，17 個測試檔共 40 個測試通過，含 120 人併發搶票、抽籤重算 100 次、合約的記憶體內 EVM 測試與例外情境測試。
- 合約已部署到 ME EVM Testnet（Chain ID 400，2026-12-05 UTC），活動設定雜湊寫入後讀回一致。證據檔：[`evidence/deploy/20261205T151244Z.json`](./evidence/deploy/20261205T151244Z.json)。

| 項目 | 合約地址 | 交易 Hash |
|---|---|---|
| `FairDropProofRegistry` | `0x1cAEFe5258c8beECC2a04f264d24Ad27ae9366AB` | `0x86f4f3ce2ed7519717a04a58097d36451bff6e415562d3c3339836f50c113801` |
| `FairDropTicket721` | `0xbac5DEf002111A805aEF0256fdb345982a6130E2` | `0xe2cd672f20b721f540071e32e572e3596b77c0fc1e609b2f957740b28ae97fae` |
| `registerEvent` 寫入與讀回 | 活動 `configHash` | `0xbc67f02592161763a4eb889ff20e30e4d03631cdae1d39c62f5b1ccded14cdf2` |

**已知限制**

- **付款是模擬的**，沒有使用 MEC 結算，也不處理真實金流。
- **API 目前使用記憶體儲存**，重啟後資料會消失，示範資料會重建。`prisma/` 的 PostgreSQL Schema 與 repository 已寫好，但 API 尚未全面切至資料庫；且執行期 API 的 Outbox 暫以模擬廣播器運作，不會在網頁操作時自動送出實鏈交易。
- **ME ID 有兩種模式**：`sdk` 需要真實綁定的帳號；官方正式的 ME ID 登入與授權流程尚未確認，目前展示用 `demo` 模式。
- **示範資料的抽籤使用本地簽發的模擬 drand 回合**，並非真實的 drand 網路輸出；引擎本身有實作真實 drand 簽章驗證。
- **合約只部署在測試網，未經審計**。票券合約的鏈上與鏈下所有權如何同步尚未定案。
- **場館座位圖是示意配置**，不是任何場館的真實座位。
- **建立活動表單目前只能設定一個票區**；示範活動的 3 個票區是由種子資料建立的。稽核紀錄也還沒記錄購票、付款、核銷與轉讓。
- **規格文件尚未完全同步**：`docs/FairDrop_PRD_v2.1.md` 內仍有部分段落把鏈上部署標為「待取得 Testnet MEC」，與上述實際結果不符，以本 README 為準。
- 併發防超賣已通過記憶體（120 人）與真實 PostgreSQL `FOR UPDATE`（50 筆）整合測試，但尚未針對生產環境多節點高流量進行大型壓力測試。

## 使用說明

**參與者**：登入並完成 ME ID 驗證 → 活動頁按「立即購票」進入購票頁，依序選票區、選座位、確認付款（座位會保留到付款期限，期間關閉頁面也不會失去）；或在抽籤活動按「報名參加公平抽籤」→ 在「我的票券」顯示 QR Code 入場，或轉讓給朋友 → 抽籤後到公開驗證頁看「我的抽籤結果」。待付款的訂單也可以從「我的訂單」回到付款步驟。

**主辦方**：`/organizer/events/create` 建立活動（模式、票價、數量、每人限購、逾時名額流向、是否允許轉讓）→ 發布後規則以雜湊鎖定 → 抽籤模式在活動管理頁 `/organizer/events/<活動ID>` 發布 Commitment（秘密值在瀏覽器隨機產生並只存在本機）、鎖定名單、開獎 → 在同一頁「現場驗票」。只有活動的建立者能操作抽籤、驗票與狀態切換。

**管理員**：`/admin` 檢視平台總覽、稽核紀錄與區塊鏈狀態（需主辦方或管理員身分；一般參與者的選單不會出現主辦方後台與管理員）。

| 頁面 | 用途 |
|---|---|
| `/events`、`/events/[id]` | 活動列表與詳情（規則、票區、購票入口、抽籤報名） |
| `/events/[id]/buy` | 分步驟購票：須知 → 票區 → 座位 → 付款 → 完成（`?demo=1` 顯示 Demo 工具） |
| `/my/orders`、`/my/tickets`、`/my/notifications`、`/my/profile` | 訂單、票券與 QR、通知、個人資料 |
| `/organizer/dashboard`、`/organizer/events/create`、`/organizer/events/[id]` | 主辦方後台（活動管理、抽籤、現場驗票） |
| `/verify/lottery/[id]` | 公開抽籤驗證頁 |
| `/admin` | 管理員後台 |

| API 類別 | 代表端點（`http://localhost:4000`） |
|---|---|
| 驗證 | `POST /api/auth/nonce`、`/verify-signature`、`/demo-login`（僅 demo 模式）、`/logout`、`GET /api/auth/me` |
| 身分 | `POST /api/identity/me-id/verify`、`GET /api/identity/status` |
| 活動 | `GET /api/events`、`GET /api/events/:id`、`POST /api/events/:id/publish`、`GET /api/events/:id/venue` |
| 排隊 | `POST /api/events/:id/queue`、`/queue/heartbeat`、`/queue/leave`、`GET /queue/status` |
| 抽籤 | `/api/events/:id/lottery/init`、`/register`、`/lock`、`/execute`、`/results`、`/verify-bundle`、`/proof/:participantKey`（init、lock、execute 限主辦方） |
| 訂單 | `POST /api/orders`、`/api/orders/:id/cancel`、`/mock-payment`、`/mock-refund` |
| 票券 | `GET /api/tickets/:id/qr`、`POST /api/tickets/:id/transfer`、`POST /api/transfers/:id/accept`、`POST /api/check-in/verify`（限該活動主辦方） |
| 區塊鏈 | `GET /api/blockchain/network-status`、`/records/:eventId`、`/transactions/:txHash` |

**常見問題**

- 登入顯示 `DEMO_MODE_DISABLED`：目前為 `sdk` 模式，請把 `ME_ID_MODE` 設為 `demo` 後重啟 API。
- 前端連不到 API：確認 API 在 4000 埠執行，並檢查 `NEXT_PUBLIC_API_URL` 與 `WEB_ORIGIN`。
- `npm install` 找不到 `meta-earth-js-sdk`：先完成上面第 1 步建置 `vendor/meta-earth-js-sdk`。

## 資安與隱私原則

- `.env` 只在本機使用，私鑰與助記詞絕不提交到 Git、Log 或證據檔。
- 鏈上零個資：合約只存 `bytes32` 雜湊與活動專屬去識別化的 `nullifier`，不放原始 DID、姓名、電話、Email 或 QR Token。
- QR Code 只含票券編號、隨機碼、版本與簽章，不含個資。
