# FairDrop × Meta Earth 公平活動票券與可驗證抽籤平台

> **Slogan:** *Fair Chances. Verifiable Results.*（公平參與，結果可驗證）

FairDrop 是一套結合 **Meta Earth（ME ID）一人一次資格驗證**、**後端高併發原子防超賣排隊**、**Commit-Reveal + drand BLS + Merkle Tree 可獨立重算公平抽籤**、**防偽動態版本 QR Code 核銷**，以及 **ME Network EVM 智能合約存證** 的演唱會與大型活動售票平台。

## 這個專案在做什麼？

演唱會開賣時，大家常遇到三件事：系統當機甚至把同一張票賣給多人、黃牛用大量帳號和機器人搶光、號稱抽籤卻只能相信主辦方。

**FairDrop 是一個讓搶票公平、而且可以被檢查的售票平台。**

| 常見問題 | FairDrop 的做法 |
|---|---|
| 一個人開很多帳號 | 以 Meta Earth ME ID 確認真人，每場活動每人只有一次資格 |
| 開賣當機、票被重複賣出 | 後端逐一扣除名額，高併發也不超賣 |
| 抽籤是黑箱 | 抽籤過程與結果公開，任何人都能用驗證工具自己重算 |
| 票被盜用或複製 | QR Code 有簽章、不含個資，入場掃描即核銷，轉讓後舊碼失效 |
| 人離開或反悔，名額被浪費 | 取消與付款逾時會自動釋出，並由候補遞補 |

**三種分配方式**（主辦方建立活動時選擇）：FastPass（先到先得，像領號碼牌）、LuckyDraw（公開抽籤）、Hybrid（兩者混合）。

**一張票的流程**：登入驗證 → 取得資格（排隊或抽籤）→ 選位保留 → 付款（示範版為模擬付款）→ 出示 QR Code 入場。

> 本專案為 Hackathon 示範版：付款為模擬、場館座位圖為示意配置，鏈上合約部署於 ME EVM 測試網。

---

## ME Network EVM Testnet 真實鏈上部署證據（Gate C — VERIFIED PASS）

- **網路資訊**：ME Hub Testnet (`mechain_400-1`) ／ ME EVM Testnet (`Chain ID: 400`, RPC `http://118.175.0.249:8545`)
- **部署時間（UTC）**：`2026-12-05T15:12:44.985Z`
- **完整證據檔案**：[`evidence/deploy/20261205T151244Z.json`](./evidence/deploy/20261205T151244Z.json)

| 項目 | 合約地址 / 內容 | 交易 Hash (`TxHash`) |
|---|---|---|
| **`FairDropProofRegistry` (v1)** | `0x1cAEFe5258c8beECC2a04f264d24Ad27ae9366AB` | `0x86f4f3ce2ed7519717a04a58097d36451bff6e415562d3c3339836f50c113801` |
| **`FairDropTicket721` (v1 ERC-721)** | `0xbac5DEf002111A805aEF0256fdb345982a6130E2` | `0xe2cd672f20b721f540071e32e572e3596b77c0fc1e609b2f957740b28ae97fae` |
| **鏈上寫入與讀回驗證 (`registerEvent`)** | 成功寫入活動 `configHash` 並由 `getEventProofData` 讀回一致 | `0xbc67f02592161763a4eb889ff20e30e4d03631cdae1d39c62f5b1ccded14cdf2` |

---

## v2.1 新增功能

- **場館座位分區與選位**：活動頁整合 `VenueTicketingPanel`（Demo 模擬場館配置，非官方座位圖），支援票區／逐席選位、AVAILABLE／RESERVED／SOLD 狀態與限時保留。
- **排隊序號顯示與離開／失聯處理**：排隊中顯示序號，心跳逾時才釋出；已取得資格或已保留座位者關閉頁面不會立即失去名額。
- **主動取消與逾時釋出**：`POST /api/orders/:id/cancel` 轉為 CANCELLED；未付款逾期由後端 `expiry-sweeper` 定時轉為 EXPIRED，原子釋出座位並遞補候補，重複觸發不會重複釋出。
- **名額釋出稽核紀錄**：記錄釋出原因（主動取消、付款逾時、心跳逾時、候補逾時）、分配池與遞補對象。
- 測試：`apps/api/test/venue.exceptions.test.ts` 涵蓋上述例外情境。AI 功能不納入本版。

---

## 專案架構（Monorepo 目錄導覽）

| 路徑 | 說明 |
|---|---|
| [`apps/web`](./apps/web) | Next.js 15 + React 19 + Tailwind CSS 前端網站（活動瀏覽、錢包簽章登入、FastPass 排隊、Mock 付款、QR 驗票、公開抽籤驗證頁、主辦方與管理員後台） |
| [`apps/api`](./apps/api) | Fastify + TypeScript 後端 API 伺服器（身分驗證、排隊與訂單、抽籤流程、稽核紀錄、區塊鏈狀態查詢與 Demo 種子資料） |
| [`packages/me-sdk-adapter`](./packages/me-sdk-adapter) | 官方 `meta-earth-js-sdk` 封裝轉接器（`0x` ↔ `me1` 轉換、主／子帳戶 ME ID 歸一化、活動專屬 `participantKey` 與 `demo` 示範模式） |
| [`packages/lottery`](./packages/lottery) | 公平抽籤核心引擎（v1.0.0 與 v1.1.0：Domain-Separated Commit-Reveal、drand BLS 簽章驗證、Canonical Merkle Tree & Proof） |
| [`packages/allocation`](./packages/allocation) | `FastPass` 原子序號防超賣佇列與 `Hybrid` 雙池分配／逾時回流引擎（支援記憶體與 PostgreSQL `FOR UPDATE` Repository） |
| [`packages/ticketing`](./packages/ticketing) | 訂單、Mock Payment / Refund、HMAC 零個資防偽 QR Code 原子核銷與兩步驟官方轉讓（`tokenVersion` 舊碼失效機制） |
| [`contracts/`](./contracts) | `FairDropProofRegistry.sol`（EIP-712 Attester + Nullifier + 證明鎖定）與 `FairDropTicket721.sol`（受控官方轉讓 ERC-721） |
| [`cli/fairdrop-verify.ts`](./cli/fairdrop-verify.ts) | 第三方獨立抽籤驗算 CLI（支援 v1.0.0 與 v1.1.0 公開 JSON Bundle 離線重算驗證） |
| [`prisma/schema.prisma`](./prisma/schema.prisma) | PostgreSQL 資料庫 Schema 與初始 Migration |
| [`docs/FairDrop_PRD_v2.1.md`](./docs/FairDrop_PRD_v2.1.md) | 完整產品需求規格書（PRD / SRS v2.1；v2.0 保留於 `docs/FairDrop_PRD_v2.0.md`） |
| [`docs/ME_TECH_VERIFICATION_REPORT.md`](./docs/ME_TECH_VERIFICATION_REPORT.md) | Meta Earth 技術驗證與鏈上實測報告（v1.1，Gate A～Gate E 全數通過） |

---

## 快速啟動與測試指南

### 1. 安裝依賴與建置官方 SDK

> **備註**：`meta-earth-js-sdk` 目前尚未發布至公開 npm registry，本專案鎖定官方 GitHub 儲存庫於 `vendor/meta-earth-js-sdk` 本地編譯連結。

```powershell
# 若尚未建置 vendor/meta-earth-js-sdk：
git clone https://github.com/openmetaearth/meta-earth-js-sdk.git vendor/meta-earth-js-sdk
npm.cmd install --legacy-peer-deps --prefix vendor/meta-earth-js-sdk
npm.cmd run build --prefix vendor/meta-earth-js-sdk

# 安裝主專案與所有 workspaces 套件
npm.cmd install
```

### 2. 設定環境變數 (`.env`)

複製 `.env.example` 為 `.env`，並確認填入開發用 HMAC Secrets（至少 16 字元）。若要在無真實 ME ID 綁定的測試錢包下體驗完整購票流程，請設定 `ME_ID_MODE=demo`：

```powershell
Copy-Item .env.example .env
```

### 3. 執行型別檢查與自動化測試

```powershell
# TypeScript 型別檢查
npm.cmd run typecheck

# 執行單元測試、EVM 合約測試、120 併發搶票、抽籤 100 次重算與 API 整合測試
npm.cmd test
```

### 4. 啟動網站（後端 API + 前端 Web）

開啟兩個終端機視窗分別於**專案根目錄**執行：

```powershell
# 終端機 1：啟動後端 API 伺服器 (http://localhost:4000)
npx.cmd tsx apps/api/src/server.ts

# 終端機 2：啟動前端網站 (http://localhost:3000)
npm.cmd --workspace @fairdrop/web run dev
```

啟動後開啟瀏覽器前往 `http://localhost:3000` 即可操作完整平台功能。

### 5. 鏈上合約查驗與第三方抽籤驗證 CLI

```powershell
# 查驗已部署於 ME EVM Testnet (Chain ID 400) 的真實合約 Bytecode 與交易數
npx.cmd tsx scripts/verify-deployment.ts 0x1cAEFe5258c8beECC2a04f264d24Ad27ae9366AB
npx.cmd tsx scripts/verify-deployment.ts 0xbac5DEf002111A805aEF0256fdb345982a6130E2

# 使用獨立驗證 CLI 重算公開抽籤 Bundle
npx.cmd tsx cli/fairdrop-verify.ts poc/lottery/sample-public-bundle.json
```

---

## 使用說明

### 環境需求

- Node.js（本機以 v24 測試）、npm、Git、PowerShell（Windows）。
- PostgreSQL 為選用：預設以記憶體儲存運行，Demo 與測試不需要資料庫；API 目前未連接資料庫，`prisma/` 為正式部署用的 Schema。

### `.env` 必填欄位

| 變數 | 說明 |
|---|---|
| `SESSION_SECRET`、`QUEUE_HMAC_SECRET`、`QR_HMAC_SECRET`、`PARTICIPANT_HMAC_SECRET` | 後端密鑰，各自至少 16 字元，請自行產生隨機字串，不可提交至 Git |
| `ME_ID_MODE` | `sdk`（預設，真實錢包簽章與 ME ID 查詢）或 `demo`（快速登入示範帳號，介面會標示 DEMO） |
| `PORT`、`WEB_ORIGIN` | API 埠號（預設 4000）與前端網址（預設 `http://localhost:3000`） |
| `NEXT_PUBLIC_API_URL` | 前端呼叫的 API 位址，預設 `http://localhost:4000` |
| `ME_EVM_RPC_URL`、`ME_EVM_CHAIN_ID` | ME EVM Testnet 連線資訊，已有預設值 |
| `ME_TEST_DEPLOYER_PRIVATE_KEY` | 僅在自行重新部署合約時需要，請勿提交 |

### 快速體驗（Demo 模式）

1. 在 `.env` 設定 `ME_ID_MODE=demo` 並填入四組密鑰。
2. 依「快速啟動」啟動 API 與 Web，API 首次啟動會自動建立示範活動（含 Hybrid 演唱會）。
3. 開啟 `http://localhost:3000`，使用 Demo 快速登入，可選 `alice`、`bob`（一般參與者）或 `organizer`（主辦方）。

### 各角色操作流程

**參與者**
1. 在「活動」頁選擇活動，登入後完成 ME ID 資格驗證。
2. 依活動模式操作：FastPass 加入排隊並依序號等待；LuckyDraw 在報名期間登記；Hybrid 兩者皆適用。
3. 取得資格後，在場館選位面板選擇票區／座位，系統限時保留。
4. 在「我的訂單」於期限內完成模擬付款；也可主動取消，逾時未付款會自動釋出並遞補候補。
5. 在「我的票券」顯示動態 QR Code 入場，或對票券發起官方轉讓。
6. 抽籤結束後，到公開驗證頁 `/verify/lottery/<活動ID>` 檢視並重算結果。

**主辦方（organizer）**
1. 於 `/organizer/events/create` 建立活動：選擇分配模式、票種與數量、付款期限、是否允許轉讓。
2. 在主辦方後台發布活動，LuckyDraw／Hybrid 依序執行鎖定名單、Commit、取得 drand 隨機數、Reveal 與抽樣。
3. 於 `/organizer/dashboard` 查看統計；入場核銷在活動管理頁 `/organizer/events/<活動ID>` 進行。

**管理員**：`/admin` 檢視平台總覽、稽核紀錄與區塊鏈狀態。

### 主要頁面

| 路徑 | 用途 |
|---|---|
| `/events`、`/events/[id]` | 活動列表與詳情（排隊、報名、場館選位） |
| `/my/orders`、`/my/tickets`、`/my/notifications`、`/my/profile` | 訂單、票券與 QR、通知、個人資料 |
| `/organizer/dashboard`、`/organizer/events/create`、`/organizer/events/[id]` | 主辦方後台 |
| `/verify/lottery/[id]` | 公開抽籤驗證頁 |
| `/admin` | 管理員後台 |

### API 概覽（後端 `http://localhost:4000`）

| 類別 | 代表端點 |
|---|---|
| 驗證 | `POST /api/auth/nonce`、`/api/auth/verify-signature`、`/api/auth/demo-login`（僅 demo 模式）、`/api/auth/logout`、`GET /api/auth/me` |
| 身分 | `POST /api/identity/me-id/verify`、`GET /api/identity/status` |
| 活動 | `GET /api/events`、`GET /api/events/:id`、`POST /api/events/:id/publish`、`GET /api/events/:id/venue` |
| 排隊 | `POST /api/events/:id/queue`、`/queue/heartbeat`、`/queue/leave`、`GET /queue/status` |
| 抽籤 | `/api/events/:id/lottery/register`、`/lock`、`/execute`、`/results`、`/verify-bundle` |
| 訂單 | `POST /api/orders`、`/api/orders/:id/cancel`、`/mock-payment`、`/mock-refund` |
| 票券 | `GET /api/tickets/:id/qr`、`POST /api/tickets/:id/transfer`、`POST /api/transfers/:id/accept`、`POST /api/check-in/verify` |
| 區塊鏈 | `GET /api/blockchain/network-status`、`/api/blockchain/records/:eventId`、`/transactions/:txHash` |

### 常見問題

- **登入顯示 `DEMO_MODE_DISABLED`**：目前為 `sdk` 模式，請改用錢包簽章登入，或將 `ME_ID_MODE` 設為 `demo` 後重啟 API。
- **前端連不到 API**：確認 API 正在 4000 埠執行，並檢查 `NEXT_PUBLIC_API_URL` 與 `WEB_ORIGIN`。
- **`npm install` 找不到 `meta-earth-js-sdk`**：請先執行「快速啟動」第 1 步建置 `vendor/meta-earth-js-sdk`。
- **重啟後資料消失**：預設使用記憶體儲存，示範資料會於啟動時重新建立。

---

## 資安與隱私原則

- **私鑰不落地版控**：`.env` 僅限本機測試使用，絕不將任何私鑰（`PRIVATE_KEY`）或助記詞（`MNEMONIC`）提交至 Git、Log 或證據檔案。
- **鏈上零個資（Zero PII On-Chain）**：鏈上合約僅儲存 `bytes32` 雜湊摘要與活動專屬去識別化 `nullifier`，絕不將原始 DID、姓名、電話、Email 或 QR Token 上鏈。
- **模擬金流透明標示**：MVP 採用 Mock Payment 展示訂單保留、逾時釋出與候補遞補，不會產生真實金錢交易。
