# FairDrop × Meta Earth 公平活動票券與可驗證抽籤平台

> **Slogan:** *Fair Chances. Verifiable Results.*（公平參與，結果可驗證）

FairDrop 是一套結合 **Meta Earth（ME ID）一人一次資格驗證**、**後端高併發原子防超賣排隊**、**Commit-Reveal + drand BLS + Merkle Tree 可獨立重算公平抽籤**、**防偽動態版本 QR Code 核銷**，以及 **ME Network EVM 智能合約存證** 的演唱會與大型活動售票平台。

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

## 資安與隱私原則

- **私鑰不落地版控**：`.env` 僅限本機測試使用，絕不將任何私鑰（`PRIVATE_KEY`）或助記詞（`MNEMONIC`）提交至 Git、Log 或證據檔案。
- **鏈上零個資（Zero PII On-Chain）**：鏈上合約僅儲存 `bytes32` 雜湊摘要與活動專屬去識別化 `nullifier`，絕不將原始 DID、姓名、電話、Email 或 QR Token 上鏈。
- **模擬金流透明標示**：MVP 採用 Mock Payment 展示訂單保留、逾時釋出與候補遞補，不會產生真實金錢交易。
