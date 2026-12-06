# FairDrop — 讓搶票公平、而且可以被檢查的售票平台

> *Fair Chances. Verifiable Results.*（公平參與，結果可驗證）

**給誰用**：舉辦演唱會與熱門活動的主辦方，以及想公平搶到票的參加者。
**解決什麼**：一人開多帳號搶票、開賣當機甚至同一張票賣給多人、號稱抽籤卻只能相信主辦方。FairDrop 用 Meta Earth ME ID 確認一人一次資格，用後端逐一扣庫存避免超賣，並讓抽籤結果公開、任何人都能自己重算驗證。

## 畫面

以下截圖由瀏覽器 E2E（`npm run e2e:screenshots`）自動操作完整流程時拍下：主辦方建立有押金的抽籤活動 → Alice、Bob 報名 → 開獎 → 選位付款 → 動態 QR 驗票 → 活動結束後結算未出席。

| 主辦方建立抽籤活動：押金 50 MEC、保證金 500 MEC、最晚開獎時間 | 報名抽籤，押金 50 MEC 鎖定 |
|---|---|
| ![主辦方建立活動](./docs/screenshots/organizer-create.png) | ![活動頁與抽籤報名](./docs/screenshots/event-detail.png) |

| 公開抽籤驗證：自己的結果、Merkle root、可下載資料重算 | 中籤後選座位（報名押金沿用，不重複收） |
|---|---|
| ![抽籤驗證](./docs/screenshots/lottery-verify.png) | ![選座位](./docs/screenshots/buy-seats.png) |

| 確認付款，座位保留倒數 | 入場 QR 每 30 秒換新，截圖轉傳的舊碼無效 |
|---|---|
| ![確認付款](./docs/screenshots/buy-confirm.png) | ![票券與 QR](./docs/screenshots/ticket-qr.png) |

| 主辦方驗票與未出席結算：Bob 未到，沒收 50 MEC | 押金紀錄：Alice 入場退回，另分到沒收的 50 MEC |
|---|---|
| ![主辦方活動管理](./docs/screenshots/organizer-manage.png) | ![押金紀錄](./docs/screenshots/deposits.png) |

以上為本機 Demo 畫面：付款、押金帳本與場館座位圖皆為示範用，不會動到真實的 MEC。

## 為什麼做，以及取捨

演唱會開賣時，搶票的公平性只能靠相信平台。FairDrop 想做到的是：規則在購買前公開，結果事後可以檢查。

三個關鍵決策：

1. **抽籤用 Commit-Reveal 加 drand，不用鏈上隨機數。** 向官方查詢時，Meta Earth 沒有確認提供 VRF 或隨機數預言機（見 [`docs/ME_OFFICIAL_QUESTIONS.md`](./docs/ME_OFFICIAL_QUESTIONS.md)）。所以改為主辦方先封存秘密值、再混入公開的 drand 隨機數，任何人都能離線重算。代價是多依賴一個外部隨機信標。
2. **庫存與排隊由後端原子處理，鏈上只存證明。** 搶票要的是高併發與即時回應，不適合把每一筆扣庫存都放在鏈上，因此名額扣除、訂單與核銷都在後端完成，合約只記錄雜湊與去識別化的 nullifier，不放任何個資。代價是平台後端仍是庫存的權威來源，公平性靠公開證明來檢查，而不是靠鏈本身強制。
3. **三種分配模式共用同一套身分與票券。** FastPass（先到先得）、LuckyDraw（公開抽籤）、Hybrid（雙池混合）由主辦方選擇，Hybrid 的兩個名額池有不變量檢查，逾時未付款的名額會回流。
4. **用押金與保證金讓雙方都有成本。** 參加者報名或購票時鎖一筆押金，入場或未中籤即退回，未出席則沒收；主辦方發布抽籤時鎖保證金，超過最晚開獎時間沒開獎，任何人都能取消抽籤並把保證金平分給報名者。設定在發布時一起寫進 `settingsHash`，事後不能改。規格見 [`docs/SPEC_DEPOSIT_BOND.md`](./docs/SPEC_DEPOSIT_BOND.md)。代價是參加者需要先有 MEC；目前網頁版的押金是 Demo 帳本，`FairDropEscrow` 合約已寫好並測試，但尚未部署。

購票畫面刻意做得跟一般售票網站一樣，一步一頁：購票須知 → 選擇票區 → 選擇座位 → 確認付款 → 完成。我們**不放驗證碼**：驗證碼要擋的是一人多帳號與腳本，這件事已由 ME ID 一人一次與後端排隊處理，再加驗證碼只會拖慢真人。排隊進入待機等候室時只顯示排隊狀態與提示，不顯示排隊序號或假的進度條。

## 3 分鐘跑起來

**前置條件**：Node.js（Windows 以 v24、Linux 以 v22 測試過）、npm、Git。執行前後端預設使用記憶體儲存、**不需先裝 PostgreSQL**；若要連資料庫整合測試一起跑，再啟用本機 PostgreSQL。

**macOS / Linux：一行完成安裝**

```bash
bash scripts/setup.sh
```

[`scripts/setup.sh`](./scripts/setup.sh) 會：取得官方 SDK 並核對固定的 commit、建置 SDK、`npm install`，並在 `.env` 不存在時從 `.env.example` 產生一份（四組密鑰填入隨機值、`ME_ID_MODE=demo`、`DATABASE_URL` 清空）。重跑是安全的，既有的 SDK 與 `.env` 不會被覆蓋。

**Windows（PowerShell）**

```powershell
# 1. 建置官方 SDK（尚未發布到 npm，需從 GitHub 取得；腳本會核對固定的 commit）
powershell -ExecutionPolicy Bypass -File scripts/setup-sdk.ps1

# 2. 安裝依賴並複製環境變數範本
npm.cmd install
Copy-Item .env.example .env
```

編輯 `.env`：把 `SESSION_SECRET`、`QUEUE_HMAC_SECRET`、`QR_HMAC_SECRET`、`PARTICIPANT_HMAC_SECRET` 各填入至少 16 字元的隨機字串，並設定 `ME_ID_MODE=demo`（不需要真實 ME ID 就能體驗完整流程）。

> **PostgreSQL 測試切換**：`.env.example` 預設填有本機 `DATABASE_URL`。若本機**沒有啟動 PostgreSQL**，請把 `.env` 中的 `DATABASE_URL=` 清空（測試會自動略過 2 項 DB 整合測試，其餘照常執行）；若本機**已啟動 PostgreSQL**，可保留 `DATABASE_URL` 並先執行 `npx prisma migrate deploy`，連同 DB 整合測試一起跑。

**啟動**（Windows 請把 `npx`、`npm` 換成 `npx.cmd`、`npm.cmd`）

```bash
# 後端 API（http://localhost:4000），啟動時會自動建立 3 場示範活動
npx tsx apps/api/src/server.ts
```

```bash
# 另開一個終端機，啟動前端（http://localhost:3000）
npm --workspace @fairdrop/web run dev
```

開啟 `http://localhost:3000`，到「我的帳戶」使用 **Demo 快速登入**，可選 `alice`、`bob`（一般參與者）或 `organizer`（主辦方；3 場示範活動都屬於這個帳號）。

```bash
# 驗證：前後端型別檢查與全部單元／整合測試
npm run typecheck
npm run typecheck --prefix apps/web
npm test
```

```bash
# 瀏覽器 E2E（Playwright）：API 與前端沒在跑時會自動以 demo 模式啟動
npm run e2e
```

```bash
# 同上，並把截圖更新到 docs/screenshots/
npm run e2e:screenshots
```

第一次跑 E2E 前，若本機沒有 Playwright 的瀏覽器，先執行 `npx playwright install chromium`。

### 一次完整體驗

**先到先得購票**

1. 以 `alice` 登入，進入「FAIRDROP LIVE 2026」，按「立即購票」。
2. 在購票頁依序：勾選購票須知 → 選票區 → 點選座位 → 確認付款（模擬，不會扣款）。
3. 到「我的票券」打開 QR Code；QR 每 30 秒換一次，按「複製 QR 內容（示範用）」。
4. 以 `organizer` 登入，進活動管理頁的「現場驗票」貼上並驗票；同一張再驗一次會被拒絕，超過換新時間的舊 QR 也會被拒絕。

**有押金的公平抽籤**（與上方截圖、E2E 相同的流程）

1. `organizer` 在 `/organizer/events/create` 選「公開抽籤」，填每人押金、主辦方保證金與最晚開獎時間後發布。
2. 在活動管理頁發布抽籤承諾（同時鎖定保證金）。
3. `alice`、`bob` 在活動頁報名，押金從 Demo 帳本鎖定（每個示範帳號起始 1000 MEC）。
4. `organizer` 鎖定名單並開獎：未中籤者押金立即退回，保證金退回主辦方；中籤者從活動頁的「前往購票」選位付款。
5. 驗票時押金退回；按「快轉到活動結束之後」（僅 demo 模式），再按「結算未出席」：未入場者的押金依活動設定分給出席者或主辦方。到 `/my/deposits` 看每一筆押金的狀態。
6. 若主辦方超過最晚開獎時間仍未開獎，任何登入者都能取消抽籤：押金全數退回，保證金平分給報名者。
7. 開啟 `/verify/lottery/<活動ID>`，點「查 Proof」看結果，或下載公開資料用 CLI 重算：

```bash
npx tsx cli/fairdrop-verify.ts poc/lottery/sample-public-bundle.json
```

示範活動也可在活動管理頁按「載入示範 Seed」揭露預先承諾的秘密值後開獎。

**展示斷線、逾時等例外情況**：在 `demo` 模式下，把購票頁網址加上 `?demo=1`（例如 `/events/<活動ID>/buy?demo=1`），右下角會出現「Demo 工具」，可以進入排隊等候室、模擬斷線與重新連線、生成搶票人潮、模擬付款失敗、快轉付款逾時。一般使用者看不到這個面板。

### 環境變數

| 變數 | 說明 |
|---|---|
| 四組 `*_SECRET` | 後端密鑰，各至少 16 字元，不可提交 |
| `ME_ID_MODE` | `sdk`（預設，透過官方 SDK 查詢 ME ID）、`rest`（不經 SDK，直接查 `ME_HUB_REST` 的 ME Hub REST 端點）或 `demo`（快速登入示範帳號；示範用的時間快轉只在這個模式開放） |
| `ME_HUB_REST` | `rest` 模式查詢的 ME Hub REST 位址，已有測試網預設值 |
| `ME_ID_DEMO_ALIASES` | 僅 demo：`0xabc=alice,0xdef=alice` 讓多個錢包對應同一個示範 ME ID，用來展示「一個 ME ID 只算一個人」 |
| `DATABASE_URL` | PostgreSQL 連線字串；不測 DB 時可留空略過 |
| `PORT`、`WEB_ORIGIN` | API 埠號（預設 4000）與前端網址（預設 `http://localhost:3000`） |
| `RATE_LIMIT_MAX` | 每個 IP 每分鐘的請求上限（預設 600；E2E 啟動 API 時設為 5000） |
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
| 押金帳本、保證金、未出席結算、購票資格、Demo 時間快轉 | [`apps/api/src/services/deposits.ts`](./apps/api/src/services/deposits.ts)、[`deposit-flows.ts`](./apps/api/src/services/deposit-flows.ts)、[`routes/deposits.ts`](./apps/api/src/routes/deposits.ts)、共用型別 [`packages/shared/src/deposits.ts`](./packages/shared/src/deposits.ts) |
| 一個 ME ID 只算一個人（抽籤、排隊、限購） | [`apps/api/src/services/participant-identity.ts`](./apps/api/src/services/participant-identity.ts) |
| 智能合約 | [`contracts/`](./contracts)（`FairDropProofRegistry`、`FairDropTicket721`、`FairDropEscrow`） |
| 瀏覽器 E2E | [`e2e/demo-flow.spec.ts`](./e2e/demo-flow.spec.ts)、[`playwright.config.ts`](./playwright.config.ts) |
| 作品說明書（含實測結果） | [`docs/作品說明書.md`](./docs/作品說明書.md) |
| 押金與保證金規格 | [`docs/SPEC_DEPOSIT_BOND.md`](./docs/SPEC_DEPOSIT_BOND.md) |
| 放到真實世界會卡在哪裡 | [`docs/現實檢討.md`](./docs/現實檢討.md) |
| 原始規格與技術驗證報告 | [`docs/FairDrop_PRD_v2.1.md`](./docs/FairDrop_PRD_v2.1.md)（部分內容已與實作不同，見下方「已知限制」）、[`docs/ME_TECH_VERIFICATION_REPORT.md`](./docs/ME_TECH_VERIFICATION_REPORT.md) |

## 目前進度與已知限制

**已完成並驗證**

- 前後端型別檢查無錯誤；Vitest 23 個測試檔共 79 項，**76 通過、3 略過、0 失敗**（略過 2 項需 PostgreSQL、1 項需測試網上已知的 ME ID 子帳號）；Playwright 瀏覽器 E2E 1 個完整流程通過。內容含 120 人併發搶票 0 超賣、抽籤打亂順序重算 100 次結果一致、10 台掃描器同時掃同一張 QR 只核銷 1 次、`FairDropEscrow` 押金守恆與防重入。原始輸出：[`evidence/tests/20261206T135907Z.txt`](./evidence/tests/20261206T135907Z.txt)，逐項說明見[作品說明書 §5.2](./docs/作品說明書.md)。
- 合約已部署到 ME EVM Testnet（Chain ID 400，2026-12-05 UTC），活動設定雜湊寫入後讀回一致。證據檔：[`evidence/deploy/20261205T151244Z.json`](./evidence/deploy/20261205T151244Z.json)。

| 項目 | 合約地址 | 交易 Hash |
|---|---|---|
| `FairDropProofRegistry` | `0x1cAEFe5258c8beECC2a04f264d24Ad27ae9366AB` | `0x86f4f3ce2ed7519717a04a58097d36451bff6e415562d3c3339836f50c113801` |
| `FairDropTicket721` | `0xbac5DEf002111A805aEF0256fdb345982a6130E2` | `0xe2cd672f20b721f540071e32e572e3596b77c0fc1e609b2f957740b28ae97fae` |
| `registerEvent` 寫入與讀回 | 活動 `configHash` | `0xbc67f02592161763a4eb889ff20e30e4d03631cdae1d39c62f5b1ccded14cdf2` |

**已知限制**

- **付款是模擬的**，沒有使用 MEC 結算，也不處理真實金流。
- **押金與保證金目前是 Demo 帳本**（記憶體內，每個帳號起始 1000 MEC），畫面上有標示。`FairDropEscrow` 合約已有 14 項測試，但尚未部署到測試網：部署需要使用者自己在 `.env` 填入測試用私鑰後執行 `npm run deploy:escrow`，缺私鑰時腳本會拒絕執行，不會產生假證據。
- **API 目前使用記憶體儲存**，重啟後資料會消失，示範資料會重建。`prisma/` 的 PostgreSQL Schema 與 repository 已寫好，但 API 尚未全面切至資料庫；且執行期 API 的 Outbox 暫以模擬廣播器運作，不會在網頁操作時自動送出實鏈交易。
- **ME ID 有三種模式**：`sdk` 與 `rest` 都查詢真實的 ME Hub（後者不經 SDK，直接打 REST 端點），需要真實綁定的帳號；官方正式的 ME ID 登入與授權流程尚未確認，目前展示用 `demo` 模式。ME ID 擋得住一人多帳號，擋不住真人代抽，詳見 [`docs/現實檢討.md`](./docs/現實檢討.md)。
- **示範資料的抽籤使用本地簽發的模擬 drand 回合**，並非真實的 drand 網路輸出；引擎本身有實作真實 drand 簽章驗證。
- **合約只部署在測試網，未經審計**。票券合約的鏈上與鏈下所有權如何同步尚未定案。
- **場館座位圖是示意配置**，不是任何場館的真實座位。
- **建立活動表單目前只能設定一個票區**；示範活動的 3 個票區是由種子資料建立的。稽核紀錄也還沒記錄購票、付款、核銷與轉讓。
- **規格文件尚未完全同步**：`docs/FairDrop_PRD_v2.1.md` 是早期規格，與目前實況有出入，例如部分段落仍把鏈上部署標為「待取得 Testnet MEC」，也沒有押金、保證金、動態 QR 與購票資格檢查。以本 README、[`docs/SPEC_DEPOSIT_BOND.md`](./docs/SPEC_DEPOSIT_BOND.md) 與[作品說明書](./docs/作品說明書.md)為準。
- 併發防超賣已通過記憶體（120 人）與真實 PostgreSQL `FOR UPDATE`（50 筆）整合測試，但尚未針對生產環境多節點高流量進行大型壓力測試。

## 使用說明

**參與者**：登入並完成 ME ID 驗證 → 活動頁按「立即購票」進入購票頁，依序選票區、選座位、確認付款（座位會保留到付款期限，期間關閉頁面也不會失去）；或在抽籤活動按「報名參加公平抽籤」→ 中籤後從活動頁「前往購票」選位付款 → 在「我的票券」顯示每 30 秒換新的 QR Code 入場，或轉讓給朋友（開啟限價時，轉讓價不得高於票面）→ 抽籤後到公開驗證頁看「我的抽籤結果」，到選單的「押金」看押金狀態。待付款的訂單也可以從「我的訂單」回到付款步驟。

**主辦方**：`/organizer/events/create` 建立活動（模式、票價、數量、每人限購、逾時名額流向、是否允許轉讓、押金、保證金、最晚開獎時間、未出席押金流向）→ 發布後規則以雜湊鎖定 → 抽籤模式在活動管理頁 `/organizer/events/<活動ID>` 發布 Commitment（秘密值在瀏覽器隨機產生並只存在本機）、鎖定名單、開獎 → 在同一頁「現場驗票」，活動結束後「結算未出席」。只有活動的建立者能操作抽籤、驗票與狀態切換。

**管理員**：`/admin` 檢視平台總覽、稽核紀錄與區塊鏈狀態（需主辦方或管理員身分；一般參與者的選單不會出現主辦方後台與管理員）。

| 頁面 | 用途 |
|---|---|
| `/events`、`/events/[id]` | 活動列表與詳情（規則、票區、購票入口、抽籤報名） |
| `/events/[id]/buy` | 分步驟購票：須知 → 票區 → 座位 → 付款 → 完成（`?demo=1` 顯示 Demo 工具） |
| `/my/orders`、`/my/tickets`、`/my/deposits`、`/my/notifications`、`/my/profile` | 訂單、票券與動態 QR、押金紀錄、通知、個人資料 |
| `/organizer/dashboard`、`/organizer/events/create`、`/organizer/events/[id]` | 主辦方後台（活動管理、抽籤、現場驗票、未出席結算） |
| `/verify/lottery/[id]` | 公開抽籤驗證頁 |
| `/admin` | 管理員後台 |

| API 類別 | 代表端點（`http://localhost:4000`） |
|---|---|
| 驗證 | `POST /api/auth/nonce`、`/verify-signature`、`/demo-login`（僅 demo 模式）、`/logout`、`GET /api/auth/me` |
| 身分 | `POST /api/identity/me-id/verify`、`GET /api/identity/status` |
| 活動 | `GET /api/events`、`GET /api/events/:id`、`POST /api/events/:id/publish`、`GET /api/events/:id/venue` |
| 排隊 | `POST /api/events/:id/queue`、`/queue/heartbeat`、`/queue/leave`、`GET /queue/status` |
| 抽籤 | `/api/events/:id/lottery/init`、`/register`、`/lock`、`/execute`、`/cancel-missing-reveal`、`/results`、`/verify-bundle`、`/proof/:participantKey`（init、lock、execute 限主辦方；init 鎖保證金、register 鎖押金） |
| 押金 | `GET /api/me/deposits`、`GET /api/events/:id/deposits/summary`、`POST /api/events/:id/settle-no-shows`、`POST /api/demo/time-travel`（僅 demo 模式、限主辦方） |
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
