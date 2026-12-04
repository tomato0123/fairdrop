# FairDrop 開發路線圖（Development Roadmap）

- **文件版本**：1.0（草案，待團隊確認）
- **建立日期**：2026-12-05
- **需求依據**：[`FairDrop_PRD_v2.0.md`](./FairDrop_PRD_v2.0.md)（唯一正式產品需求）
- **技術依據**：[`ME_TECH_VERIFICATION_REPORT.md`](./ME_TECH_VERIFICATION_REPORT.md)（現有能力與實測成果）
- **狀態**：**僅規劃，尚未進行任何程式碼修改**。第 0 節的「待確認決策」需團隊回覆後才開始 M0。

---

## 0. 開始前需要團隊確認的決策

| # | 決策 | 建議方案 | 為什麼需要確認 |
|---|---|---|---|
| D1 | 專案結構是否改成 npm workspaces monorepo（PRD §25.5） | **是**。`apps/web`、`apps/api`、`packages/*`；`poc/`、`contracts/`、`scripts/` 保留在原位置 | 會搬移 `src/` 的程式，影響所有 import 路徑（影響範圍見第 5 節） |
| D2 | 後端框架 | **Fastify + TypeScript**（PRD 允許 NestJS 或 Express；Fastify 輕量、內建 schema 驗證，適合比賽時程） | PRD 未指定唯一選項 |
| D3 | 資料庫環境 | **PostgreSQL + Prisma**。本機目前**沒有** PostgreSQL、Docker、Redis，需擇一：(a) 安裝 PostgreSQL 16 for Windows；(b) 使用雲端免費方案（Neon / Supabase）；(c) 安裝 Docker Desktop | 屬於本機軟體安裝或外部帳號，需由你決定 |
| D4 | 合約在部署前改版（EIP-712、OpenZeppelin、補齊 PRD 欄位） | **是**，且必須在 Testnet 部署前完成。原 PoC 合約與測試先封存到 `contracts/archive/poc-v0/` | 會改變 ABI，舊的 PoC 合約測試要跟著封存。合約還沒上鏈，**現在改版成本最低** |
| D5 | 抽籤演算法版本 | 保留 `fairdrop-lottery-v1.0.0`（讓舊 Bundle 與 CLI 仍可驗證），新增 `fairdrop-lottery-v1.1.0`（加入 Domain Separation、候補名額上限、真正的 drand BLS 驗證、新取消狀態） | PRD §9.3 要求 Domain Separation 寫入固定演算法版本；直接改 v1.0.0 會讓既有證據無法重算 |
| D6 | Hub 端點設定方式 | 在 `me-sdk-adapter` 內處理（見阻礙 B4），**不修改 SDK 原始碼** | SDK 的 Hub URL 寫死在 `src/config/define.ts`，公開設定只能覆寫 EVM RPC |
| D7 | 在專案根目錄執行 `git init` 並建立基線標籤 | **是**，tag `poc-baseline-2026-12-05` | 目前根目錄**不是** Git Repo，沒有版本保護 |
| D8 | 錢包登入的 MVP 範圍 | 以 EIP-1193 錢包（例如 MetaMask，Chain ID 400）簽署 Nonce 登入 ETH-derived 帳戶，再用 `getMeIdBySubAccount` 查詢 ME ID | 官方第三方登入流程尚未確認（PRD §10.7）；只有 Cosmos 主帳戶、沒綁 ETH 子帳戶的使用者無法用此方式登入 |

---

## 1. 現有專案檢查結果

### 1.1 目錄結構（不含 `node_modules/`、`vendor/`）

```text
新增資料夾/
├─ FairDrop_MetaEarth_Technical_Verification_Checklist.md   # 原始技術驗證清單
├─ README.md / .env.example / .gitignore / tsconfig.json / vitest.config.ts
├─ package.json / package-lock.json
├─ contracts/
│  ├─ FairDropProofRegistry.sol      # 活動證明登錄＋Attester Nullifier
│  ├─ FairDropTicket721.sol          # 受控轉讓票券（簡化版 ERC-721）
│  ├─ compile.ts                     # solc 編譯（paris, optimizer 200）
│  └─ test/fairdrop.test.ts          # @ethereumjs/evm 本地 EVM 測試
├─ src/
│  ├─ lottery/engine.ts              # Commit-Reveal、Merkle、抽籤、Bundle 驗證、participantKey
│  └─ fastpass/engine.ts             # FastPass／Hybrid／Mock Payment／Ticket／QR／轉讓（記憶體內）
├─ poc/
│  ├─ me-sdk-smoke-test/             # SDK＋Hub＋EVM 連線（含 latest-evidence.json）
│  ├─ identity-query/                # 錢包＋ME ID 查詢（含 latest-evidence.json）
│  ├─ lottery/                       # lottery.test.ts、verify-cli.ts、sample-public-bundle.json
│  ├─ fastpass/fastpass.test.ts
│  └─ evm-deploy-evidence.json       # Testnet 部署預檢證據（BLOCKED_NO_TESTNET_GAS）
├─ scripts/deploy-testnet.ts
├─ docs/  FairDrop_PRD_v2.0.md、ME_TECH_VERIFICATION_REPORT.md、ME_OFFICIAL_QUESTIONS.md
└─ vendor/meta-earth-js-sdk/         # 官方 SDK 原始碼（被 .gitignore 排除）
```

### 1.2 套件與環境

| 項目 | 現況 | 問題 |
|---|---|---|
| Node.js / npm | v24.22.1 / 11.19.1 | — |
| `meta-earth-js-sdk` | `file:vendor/meta-earth-js-sdk`，`1.0.0`，HEAD = `a56f3e936396de8689c2fc8667ad7306765eee9f` ✅ 與 PRD §17.1 相符 | `vendor/` 被 `.gitignore` 排除，**commit 沒有被任何檔案記錄**，換一台電腦無法重現（PRD 要求 Commit Pin 或 Submodule）；建置需要 `--legacy-peer-deps` |
| ethers | 6.17.0 | 與 SDK 使用的版本一致 ✅ |
| solc | 0.8.39（`evmVersion: paris`） | — |
| TypeScript / tsx / Vitest | 7.0.2 / 4.23.15 / 5.1.2 | 這些開發工具被放在 `dependencies`（第二次安裝時被移過去），應移回 `devDependencies` |
| `@ethereumjs/evm` | 測試有直接 import，但 `package.json` 沒宣告（是 `@ethereumjs/vm` 的間接依賴） | 應明確宣告 |
| 未使用的依賴 | `@ethereumjs/vm`、`@ethereumjs/tx`、`@ethereumjs/common` | 可以清掉 |
| 前端／後端／DB 依賴 | 都還沒有（無 Next.js、Tailwind、Fastify、Prisma、PostgreSQL client、QR、drand） | — |
| 本機服務 | **沒有 PostgreSQL、Docker、Redis**；根目錄不是 Git Repo | 見決策 D3、D7 |

### 1.3 網路設定（`.env.example`）

| 項目 | 值 | 實測（2026-12-04） |
|---|---|---|
| Hub Network ID | `mechain_400-1` | ✅ |
| Hub RPC / REST（文件 HTTPS） | `https://beta-hub-26657.explorer-testnet.me` / `https://beta-hub-1317...` | ✅ HTTP 200 |
| Hub REST（SDK 內建） | `http://118.175.0.249:1317`（寫死在 SDK） | ✅ 與 HTTPS 端點同步 |
| EVM RPC / Chain ID | `http://118.175.0.249:8545` / `400` | ✅ Block 5,673,696 |
| Explorer | `https://www.explorer-testnet.me/` | ✅ |

另外：`poc/identity-query/index.ts` 與 `poc/me-sdk-smoke-test/index.ts` 裡有**寫死的 IP**（PRD §17.2 禁止正式程式這樣做；PoC 可以保留，但正式 Adapter 不可以）。

### 1.4 目前測試基線（2026-12-05 05:12 重新執行）

```text
✓ poc/fastpass/fastpass.test.ts   (3 tests)
✓ poc/lottery/lottery.test.ts     (6 tests)
✓ contracts/test/fairdrop.test.ts (2 tests)
Test Files 3 passed (3) / Tests 11 passed (11) / tsc --noEmit 0 errors
```

網路腳本（`poc:smoke`、`poc:identity`、`deploy:testnet`）需要連網執行，上次結果保存在各自的 `latest-evidence.json`。

### 1.5 各模組現況

| 模組 | 檔案 | 已實作 | 與 PRD 的落差 |
|---|---|---|---|
| **Proof Registry 合約** | `contracts/FairDropProofRegistry.sol` | `registerEvent`、`commitLottery`、`setParticipantRoot`、`publishResultRoot`（各自鎖定不可覆寫）、`getEventProofData`、Writer／Attester 授權、`consumeAttestation`（Nullifier＋Attester Nonce 防重放，簽章綁定 chainId 與合約地址）、Events | ① 使用 `eth_sign` 前綴，**不是 EIP-712**（PRD §10.4 建議）② Attestation 缺 `purpose`、`issuedAt`、`schemaVersion`、`signerKeyId` ③ **沒有檢查活動是否在報名期間**（PRD §10.5）④ 沒有用 OpenZeppelin（PRD §24.4）⑤ 沒有通用的批次錨定函式（PRD §7.3 FastPass 排序摘要）⑥ Attester 撤銷生效規則未定義 |
| **Ticket721 合約** | `contracts/FairDropTicket721.sol` | mint、checkIn、revoke、官方轉讓（tokenVersion+1）、禁止直接 `transferFrom`、核銷／撤銷／過期不可轉讓 | **不是完整 ERC-721**（沒有 approve、safeTransfer、ERC-165、tokenURI）；PRD §24.3 允許 MVP 延後，但要上鏈就應該改用 OZ `ERC721` |
| **合約編譯／測試** | `contracts/compile.ts`、`contracts/test/fairdrop.test.ts` | solc 編譯、本地 EVM 正反向測試 | 本地 EVM 測試每次 `runCall` 都不保存交易紀錄；Testnet 整合測試要另外建 |
| **Commit-Reveal** | `src/lottery/engine.ts` | `createSeedCommitment`（sha256）、Reveal 驗證、`CANCELLED_MISSING_REVEAL` / `CANCELLED_INVALID_REVEAL` | ① **沒有 Domain Separation**（PRD §9.3）② Beacon 失敗被歸類成 `INVALID_REVEAL`，缺少 `CANCELLED_INVALID_BEACON`、`CANCELLED_INVALID_PARTICIPANT_ROOT`（PRD §11.3）|
| **drand Beacon** | 同上 | 只檢查 round 號碼與 hex 格式 | **沒有驗證 BLS 簽章**（PRD §9.4 明確禁止「只信任 API 字串」）；沒有實際抓取 drand |
| **Merkle Tree** | 同上 | 自有實作：sha256、葉子前綴 `0x00`、節點前綴 `0x01`、Canonical 排序 | ① **沒有個人 Merkle Proof 產生與驗證**（PRD §9.2 第 7 點、API `/lottery/proof/:participantId`）② 奇數節點用「複製最後一個」，規格要寫進演算法版本 |
| **抽籤演算法** | 同上 | HMAC-SHA256 分數排序（無 modulo 偏差）、100 次重現、正取／候補 | ① 候補 = 全部未中籤者，**沒有候補名額上限**（Demo C 要 100 正取＋50 候補）② 沒有抽籤狀態機（PRD 附錄 A.4）③ Bundle 欄位與 PRD 附錄 A.6 不同 |
| **第三方 CLI** | `poc/lottery/verify-cli.ts` | 讀取 Bundle 重算並比對 | 需要支援 v1.1.0、驗證 drand 簽章、顯示鏈上 Root 比對 |
| **participantKey** | `src/lottery/engine.ts` 的 `deriveParticipantKey` | `HMAC(secret, eventId:did)` | 放錯模組（應在 identity）；Secret 輪替策略未定義（PRD §10.3） |
| **ME ID 查詢** | `poc/identity-query/index.ts` | 實測三種查詢、主／子帳戶歸一化、錯誤會 throw | 只是腳本，**沒有正式 Adapter／Service**；沒有 DID 狀態政策（`DID_STATUS_ACTIVE` + KYC 等級門檻）；沒有 Demo 模式標記（PRD §10.6） |
| **Attester** | 只有合約端與測試中的 `Wallet.createRandom()` 簽章 | — | **沒有 Attester Service**（簽發、金鑰版本、撤銷、記錄） |
| **FastPass** | `src/fastpass/engine.ts` | 原子序號、HMAC Token、前 N 名保留、重複拒絕、逾時遞補 | ① **全部存在記憶體 Map**，用 AsyncMutex 模擬鎖 ② `maxPerUser` 被強制等於 1（Demo 要每人 2 張）③ 沒有開賣時間檢查 ④ 沒有 Idempotency Key ⑤ Token 缺 `issuedAt`、`tokenVersion` ⑥ 狀態缺 WAITING / PROCESSING / PURCHASE_AVAILABLE / SOLD_OUT |
| **Hybrid** | 同上 | 70+30 不變量、跨池排他、逾時回流 Lottery Pool | ① **抽籤中籤者直接拿到票、沒有付款**（違反 PRD §6.3「中籤者須付款」）② 沒有接上抽籤引擎，候選名單是外部直接傳入 ③ 沒有處理「名單鎖定前／後回流」的差別（PRD §8.4）④ 抽籤候補遞補沒做 |
| **Mock Payment** | 同上 | 伺服器密鑰才能結算、不可重複付款、成功才發票、Demo 標示 | ① 文字是「不會產生真實金流」，PRD 規定「**不會產生真實金錢交易**」② 沒有 Idempotency Key、沒有 REFUNDED／模擬退款 ③ 狀態用 `TIMEOUT`，PRD 是 `EXPIRED` ④ 沒有 payments 紀錄 |
| **QR 驗票** | 同上 | HMAC、tokenVersion、原子核銷、10 併發只有 1 筆成功 | ① 和排隊 Token **共用同一把 HMAC Secret** ② Nonce 沒有被記錄比對 ③ 沒有檢查掃描端所屬活動 ④ 狀態名稱 ACTIVE/CHECKED_IN 與 PRD VALID/USED 不同，缺 TRANSFERRED ⑤ 沒有 check_ins 紀錄 |
| **官方轉讓** | 同上 | 版本遞增使舊 QR 失效、核銷後不可轉讓 | 是「立即轉讓」，PRD 要「提出 → 對方接受」兩步驟；缺轉讓次數上限、截止時間、轉讓歷史 |
| **部署腳本** | `scripts/deploy-testnet.ts` | 編譯、預檢、餘額 0 時安全中止、成功時部署＋寫入＋讀取 | ① 結果寫到固定檔名 `poc/evm-deploy-evidence.json`，**再跑一次會覆蓋原本證據** ② 沒有部署 Ticket721 ③ 沒有 `verify-deployment.ts` ④ 沒有錢包時會建立臨時錢包（正式腳本應直接報錯） |

---

## 2. PRD 對照分類

### 2.1 已完成，可以直接沿用

| 功能 | 沿用的東西 | PRD |
|---|---|---|
| SDK 來源與版本 | Commit `a56f3e9` 的本地建置 | §17.1 |
| Hub / EVM 網路分離 | `.env.example` 欄位設計 | §17.2 |
| ME ID 三種查詢與歸一化邏輯 | `poc/identity-query` 的查詢流程與錯誤處理方式 | §10.2 |
| 活動專屬 participantKey | `deriveParticipantKey` 演算法 | §10.3 |
| Canonical 排序、Merkle Root 計算、抽籤核心、Bundle 重算驗證 | `src/lottery/engine.ts`（作為 v1.0.0 保留） | §9、§11 |
| FastPass／Hybrid 不變量規則、HMAC Token 簽驗、QR 簽驗、tokenVersion 失效機制 | `src/fastpass/engine.ts` 裡的**業務規則** | §7、§8、§15、§16 |
| 合約的鎖定邏輯、Nullifier 防重放 | Registry 的狀態檢查設計 | §24.2 |
| 本地 EVM 測試方式 | `@ethereumjs/evm` 測試框架 | §24.4 |
| 所有 PoC 腳本與證據檔 | 原地保留，不修改 | §34 |

### 2.2 已完成，但需要修改

| 功能 | 要改什麼 | PRD |
|---|---|---|
| Proof Registry | EIP-712、補 `purpose`/`issuedAt`/`schemaVersion`/`signerKeyId`、檢查報名期間、OZ `ECDSA`/`EIP712`/`AccessControl`、批次錨定函式、Attester 撤銷規則 | §10.4、§10.5、§24.4、§7.3 |
| Ticket721 | 改用 OZ `ERC721`，保留受控轉讓與狀態限制 | §24.3 |
| 抽籤引擎 | 新增 v1.1.0：Domain Separation、候補上限、四種取消狀態、Merkle Proof、Bundle 格式對齊附錄 A.6 | §9、§11、附錄 A.6 |
| drand | 實際抓取＋BLS 簽章驗證，固定未來 Round | §9.4 |
| 第三方 CLI | 支援 v1.1.0、驗證 drand、比對鏈上 Root | §9.8 |
| FastPass | 改成 DB 交易、每人多張、開賣時間、Idempotency、完整排隊狀態、Token 欄位 | §7、§12 |
| Hybrid | 中籤者要付款、接上抽籤引擎、名單鎖定前後回流規則、抽籤候補遞補 | §6.2、§8.3、§8.4、§13.2 |
| Mock Payment | 正確標示文字、Idempotency、REFUNDED、EXPIRED、payments 紀錄 | §14 |
| QR／票券 | 分開 Secret、記錄 Nonce、活動範圍檢查、狀態名稱、check_ins 紀錄 | §15 |
| 官方轉讓 | 兩步驟流程、次數上限、截止時間、轉讓歷史 | §16 |
| 部署腳本 | 證據寫到不覆蓋的新檔、部署 Ticket721、新增驗證腳本、沒錢包直接報錯 | §24.5 |
| participantKey | 搬到 identity 套件，定義 Secret 版本與輪替 | §10.3 |
| 依賴設定 | 開發工具移回 devDependencies、宣告 `@ethereumjs/evm`、清掉不用的套件、記錄 SDK commit | §17.1 |

### 2.3 尚未開始

- **前端**：Next.js＋Tailwind，PRD §28.2 列出的 26 個頁面（使用者 12、主辦方 8、管理員 6）。
- **後端 API**：PRD §26 全部約 40 個 API。
- **資料庫**：PRD §23 的 18 張表、Migration、唯一約束。
- **登入**：Nonce 簽章、Session（PRD §27.1）。
- **ME ID Adapter／Attester Service**（PRD §10、§27.2）。
- **活動管理**：建立／編輯／發布、票種、分配池、活動狀態機、`settings_hash`（PRD §18、附錄 A.1）。
- **抽籤狀態機**與授權 API（PRD 附錄 A.4、§26.4）。
- **鏈上服務**：`blockchain_records`、Outbox 重試、Pending／Confirmed／Failed（PRD §27.7）。
- **公開驗證頁** `/verify/lottery/:id`（PRD §11.4）。
- **防機器人**：Rate Limit、CAPTCHA（PRD §12.1）。
- **稽核紀錄** audit_logs（PRD §23.18）。
- **通知系統**（站內通知、Toast）（PRD §22）。
- **主辦方 Dashboard、管理員後台、活動統計**（PRD §18、§20）。
- **可觀測性**（PRD §29.5）、**Demo 種子資料**（PRD §30）。
- **AI 功能**（P2，PRD §21）。

### 2.4 技術上未確認或受外部條件限制

| 項目 | 現況 | 影響 | 沒解決前的做法 |
|---|---|---|---|
| Testnet MEC | 錢包餘額 0，沒有自助水龍頭 | **Gate C、PRD §32.6、Demo G 無法完成** | 其他功能照常開發；Demo G 明確顯示「尚未完成真實部署」 |
| 官方第三方 ME ID 登入流程 | 未確認 | 登入方式可能要改 | 採 D8 方案，並封裝在 Adapter 方便替換 |
| ME ID 唯一性、DID status／KYC 等級定義 | 只有實測觀察 | 資格政策可能要調整 | 政策寫成設定值，預設 `DID_STATUS_ACTIVE` 且 KYC ≥ `KYC_LEVEL_ONE`，待官方回覆調整 |
| Solidity 原生 ME ID | 未提供 | 只能用 Attester 架構 | 照 PRD §10 揭露信任邊界 |
| 官方 VRF | 未提供 | 只能用 drand | 照 PRD §9.4 標示為外部服務 |
| HTTPS EVM RPC | 未提供 | 前端不能直接連鏈 | 所有 RPC 都走後端 |
| Demo 參與者 | 不可能有 500 個真實 ME ID | Demo C 要用模擬身分 | 身分來源標記為 `DEMO`，UI 明確標示（PRD §10.6） |
| 大流量 | 只有引擎測試 | 不保證正式流量 | 補 PostgreSQL 併發測試；PRD §2.3 本來就不保證任何規模 |
| 官方信件 | 草稿已備妥，**還沒寄出** | 上面多數項目都要等回覆 | 依你的指示，不由我寄出 |

---

## 3. 需要重構的架構

| # | 重構 | 原因 | 影響 | 風險控制 |
|---|---|---|---|---|
| R1 | 改成 npm workspaces monorepo（D1） | PRD §25.5、§29.3 要求前後端分離、SDK Adapter 封裝；現在 `src/` 只是兩個 PoC 檔案 | `src/lottery`、`src/fastpass` 移到 `packages/`；PoC 測試的 import 要改 | **在 `src/*/engine.ts` 留轉接檔（re-export）**，PoC 測試完全不用改；重構前後都要跑出相同的 11 個測試結果 |
| R2 | FastPass 引擎拆成「純業務規則」＋「Repository 介面」 | 記憶體 Map 不能做正式 DB 交易、服務重啟會遺失、無法多實例 | 引擎內部結構改變 | 提供 `InMemoryRepository`（保持現在行為，讓 PoC 測試繼續通過）與 `PrismaRepository`（正式用）兩個實作 |
| R3 | 一個大引擎拆成 allocation / orders / ticketing 三個模組 | 目前 19 KB 的單一類別混合排隊、訂單、付款、票券、轉讓，難以維護與測試 | 檔案拆分 | 依 PRD §25.5 的套件劃分，逐一搬移並保持測試綠燈 |
| R4 | 合約改版成 v1（D4） | 見第 1.5 節；**必須在 Testnet 部署前完成**，否則部署後還要重新部署 | ABI 改變 | 舊合約與測試封存到 `contracts/archive/poc-v0/` 並繼續可以執行 |
| R5 | 抽籤演算法版本分流（D5） | Domain Separation 與候補上限會改變結果 | 新活動用 v1.1.0 | v1.0.0 程式碼凍結不改，舊 Bundle 仍可驗證 |
| R6 | 證據檔改為「只新增、不覆蓋」 | `deploy-testnet.ts` 會覆蓋 `poc/evm-deploy-evidence.json` | 新證據位置改為 `evidence/<類型>/<UTC 時間>.json` | 原本的 `poc/**/latest-evidence.json` 與 `poc/evm-deploy-evidence.json` 不再寫入 |

**不更換的部分**：SDK commit、ethers v6、solc 0.8.x＋paris、Solidity/EVM 路線（PRD §17.5 已決定不做 WASM）、HMAC participantKey 演算法、Attester＋Nullifier 架構。

---

## 4. 開發階段

### 4.1 依賴關係與關鍵路徑

```mermaid
flowchart TD
    M0["M0 保護現有成果與基線"] --> M1["M1 Monorepo 重構"]
    M1 --> M2["M2 合約 v1 定稿"]
    M1 --> M3["M3 資料庫、API 骨架、登入"]
    M3 --> M4["M4 ME ID Adapter 與 Attester"]
    M2 --> M4
    M3 --> M5["M5 活動管理"]
    M4 --> M6["M6 FastPass 正式化"]
    M5 --> M6
    M5 --> M7["M7 LuckyDraw 正式化"]
    M4 --> M7
    M6 --> M8["M8 Hybrid 整合"]
    M7 --> M8
    M6 --> M9["M9 訂單、付款、票券、QR、轉讓"]
    M7 --> M9
    M2 --> M10["M10 鏈上服務與 Outbox"]
    M3 --> M10
    M10 --> M11["M11 Testnet 真實部署（BLOCKED）"]
    MEC(["外部：取得 Testnet MEC"]) -.-> M11
    M3 --> M12["M12 前端頁面"]
    M8 --> M13["M13 主辦方、管理員、通知、統計"]
    M9 --> M13
    M12 --> M13
    M11 --> M14["M14 整合測試與 Demo"]
    M13 --> M14
    M14 --> M15["M15 AI 功能（P2，選做）"]
```

**關鍵路徑**：M0 → M1 → M3 → M5 → M7 → M8 → M9 → M13 → M14。
**最大外部風險**：M11 要等 Testnet MEC。M2、M10 完成後，只要拿到代幣就能立刻部署。

### 4.2 優先順序

| 優先 | 階段 | 對應 PRD 功能 |
|---|---|---|
| P0 | M0–M11、M12 使用者與主辦方頁面、M14 | F-001～F-013、F-015、F-016、F-022 |
| P1 | M9 轉讓 UI、M13 管理員／通知／統計 | F-014、F-017、F-018、F-021 |
| P2 | M15 | F-019、F-020 |

---

### M0｜保護現有成果與基線

**目的**：先把現在能跑的東西鎖住，之後任何修改都能比對、能還原。

- `git init`，第一次 commit 包含所有 PoC、證據、文件，tag `poc-baseline-2026-12-05`（D7）。
- 新增 `scripts/setup-sdk.ps1`：clone → `git checkout a56f3e9...` → `npm install --legacy-peer-deps` → build → 檢查 HEAD 是否正確。
- 新增 `vendor/SDK_LOCK.json` 記錄來源、commit、建置命令、建置日期（`.gitignore` 改成排除 `vendor/meta-earth-js-sdk/` 但保留 lock 檔）。
- 整理 `package.json`：開發工具移回 devDependencies、宣告 `@ethereumjs/evm`、移除不用的套件。**不升級任何已驗證套件的版本**。
- 新增 `evidence/README.md` 說明證據檔規則；PoC 證據檔設為唯讀。

| 新增 | 修改 |
|---|---|
| `scripts/setup-sdk.ps1`、`vendor/SDK_LOCK.json`、`evidence/README.md` | `package.json`、`.gitignore`、`README.md` |

**驗收**：
- [ ] 11 個測試全過、`tsc` 0 錯誤，結果與 1.4 節相同。
- [ ] 在刪掉 `vendor/` 的狀態下執行 `setup-sdk.ps1` 可以重建出 commit `a56f3e9` 的 SDK。
- [ ] `git status` 乾淨，且沒有任何 `.env`、私鑰被 commit。

---

### M1｜Monorepo 重構（R1、R2、R3、R5）

- 建立 `packages/shared`（型別、常數、狀態列舉）、`packages/lottery`、`packages/allocation`（FastPass＋Hybrid 規則）、`packages/ticketing`（訂單、付款、票券、QR、轉讓規則）、`packages/me-sdk-adapter`（先放空介面）。
- `src/lottery/engine.ts`、`src/fastpass/engine.ts` 改成轉接檔，`poc/` 的程式**一行都不改**。
- `packages/lottery` 中 v1.0.0 程式碼凍結。
- 引擎改成依賴 Repository 介面，提供 `InMemoryRepository`。

| 新增 | 修改 |
|---|---|
| `packages/{shared,lottery,allocation,ticketing,me-sdk-adapter}/**`、各套件 `package.json` 與 `tsconfig.json`、`tsconfig.base.json` | 根目錄 `package.json`（workspaces）、`tsconfig.json`、`vitest.config.ts`、`src/lottery/engine.ts`、`src/fastpass/engine.ts`（改成轉接） |

**驗收**：
- [ ] 原本 11 個測試不改任何測試內容就全過。
- [ ] `verify-cli.ts` 驗證既有的 `sample-public-bundle.json` 仍是 PASS。
- [ ] 每個套件可以獨立跑測試。

---

### M2｜合約 v1 定稿（R4）——要在 Testnet 部署前完成

- 舊合約與測試複製到 `contracts/archive/poc-v0/`，保持可以執行。
- 新增 OpenZeppelin 依賴（`@openzeppelin/contracts` 5.x），用 solc 的 import callback 解析路徑。
- `FairDropProofRegistry` v1：
  - EIP-712 `Attestation(eventId, participantNullifier, subjectAddress, purpose, issuedAt, expiresAt, nonce, schemaVersion)`，domain 綁定 chainId 與 verifyingContract。
  - `AccessControl` 角色：`DEFAULT_ADMIN`、`EVENT_WRITER`、`ATTESTER`；記錄 `signerKeyId`。
  - 活動加上報名期間 `registrationOpensAt/ClosesAt`，`consumeAttestation` 檢查期間（PRD §10.5）。
  - `anchorRecord(eventId, recordType, dataHash)` 給 FastPass 排序批次與票券摘要使用（PRD §7.3、§15.5）。
  - Attester 撤銷規則：撤銷後立刻拒絕新的消耗（寫進合約註解與文件）。
- `FairDropTicket721` v1：繼承 OZ `ERC721`，覆寫 `_update` 只允許發行者執行的官方轉讓，保留核銷／撤銷／過期限制與 tokenVersion。
- 測試：正向流程、重放、過期、錯誤 purpose、錯誤 chainId、錯誤合約地址、未授權、撤銷 Attester、報名期間外、重複 eventId、Root 覆寫、Ticket 狀態限制。

| 新增 | 修改 |
|---|---|
| `contracts/archive/poc-v0/**`、`contracts/test/registry.v1.test.ts`、`contracts/test/ticket721.v1.test.ts`、`packages/shared/src/eip712.ts`（前後端共用型別定義） | `contracts/FairDropProofRegistry.sol`、`contracts/FairDropTicket721.sol`、`contracts/compile.ts`、`package.json` |

**驗收**：
- [ ] PRD §24.4 每一條安全要求都有對應測試。
- [ ] 後端用 ethers `signTypedData` 簽出的 Attestation，合約驗證通過；改任何一個欄位都會失敗。
- [ ] 封存的 poc-v0 測試仍然通過。
- [ ] 在 Testnet 上 `eth_estimateGas` 部署預檢通過（唯讀、不花費代幣）。

---

### M3｜資料庫、API 骨架、登入

- 依 D3 準備 PostgreSQL。
- `prisma/schema.prisma` 建立 PRD §23 的 18 張表與唯一約束：`registrations(event_id, participant_key)`、`queues(event_id, participant_key)`、`queues(event_id, queue_number)`、`orders.idempotency_key` 等。
- `apps/api`（Fastify）：環境變數驗證（zod）、錯誤格式、Log 遮罩（地址、DID、簽章、Token）、Rate Limit、`audit_logs` 寫入、健康檢查。
- 登入：`POST /api/auth/nonce`、`POST /api/auth/verify-signature`（EIP-4361 格式訊息、Nonce 一次性且會過期）、`GET /api/auth/me`、HttpOnly Session Cookie、角色權限（PARTICIPANT / ORGANIZER / ADMIN）。

| 新增 |
|---|
| `prisma/schema.prisma`、`prisma/migrations/**`、`apps/api/src/{server.ts,config.ts,plugins/**,routes/auth.ts,lib/logger.ts,lib/audit.ts}`、`apps/api/test/auth.test.ts`、`.env.example`（新增 DB、Session、各種 Secret 欄位） |

**驗收**：
- [ ] `prisma migrate` 在乾淨資料庫上成功。
- [ ] Nonce 用過一次就失效、過期就失效；簽章地址不符會被拒絕（PRD §32.1）。
- [ ] Log 中搜尋不到完整地址、簽章或 Token。

---

### M4｜ME ID Adapter 與 Attester Service

- `packages/me-sdk-adapter`：包裝 SDK 的 `getMeIdByAddress`、`getMeIdByDid`、`getMeIdBySubAccount`、地址轉換、網路狀態；端點全部從環境變數讀取（處理方式見阻礙 B4）。錯誤分成：`NOT_BOUND`、`INACTIVE`、`NETWORK_ERROR`、`INVALID_ADDRESS`。**網路錯誤絕對不能變成「未綁定」**。
- 資格政策設定：允許的 status、最低 KYC 等級。
- Demo 身分模式：只有在 `ME_ID_MODE=demo` 時啟用，`identity_verifications.source = DEMO`，API 回應一定帶 `isDemo: true`。
- `deriveParticipantKey` 搬到這裡，加上 Secret 版本 `participant_key_version`。
- Attester Service：EIP-712 簽發、`signer_key_id`、寫入 `attestations` 表、撤銷、私鑰只從環境變數或檔案讀取且不寫進 Log。
- API：`POST /api/identity/me-id/verify`、`GET /api/identity/status`。

| 新增 |
|---|
| `packages/me-sdk-adapter/src/{adapter.ts,policy.ts,errors.ts,demo.ts}`、`packages/me-sdk-adapter/test/**`、`apps/api/src/services/{identity.ts,attester.ts}`、`apps/api/src/routes/identity.ts`、`evidence/identity/`（新的實測證據） |

**驗收**：
- [ ] 對 Testnet 實測：未綁定地址、已綁定主帳戶、已綁定子帳戶三種情況都正確（PRD §32.1）。
- [ ] 斷網時回傳 `NETWORK_ERROR`，不會放行。
- [ ] 同一 DID 的主帳戶與子帳戶得到相同 participantKey；不同活動得到不同值。
- [ ] Attester 簽章在 M2 合約的本地測試中驗證通過。

---

### M5｜活動管理

- 活動、票種、分配池 CRUD；活動狀態機（PRD 附錄 A.1）；依狀態限制哪些欄位可以修改。
- 建立活動時驗證：Hybrid 名額加總 ≤ 總票數、各時間點順序合理、付款期限、候補規則、回流政策。
- `settings_hash` = 活動設定 Canonical JSON 的 hash（發布後鎖定）。
- API：PRD §26.2。

| 新增 |
|---|
| `apps/api/src/routes/events.ts`、`apps/api/src/services/events.ts`、`packages/shared/src/event-state.ts`、`packages/shared/src/settings-hash.ts`、`apps/api/test/events.test.ts` |

**驗收**：
- [ ] 三種模式都能建立、發布（PRD §32.7）。
- [ ] 發布後不能修改分配規則；非法的狀態轉換會被拒絕。
- [ ] 同樣的設定永遠算出同樣的 `settings_hash`。

---

### M6｜FastPass 正式化

- `PrismaRepository`：用 `SELECT ... FOR UPDATE` 或 Serializable 交易分配序號與庫存。
- 每人購買上限（支援 2 張）、開賣時間檢查、`Idempotency-Key` header、完整排隊狀態（WAITING → PROCESSING → PURCHASE_AVAILABLE / RESERVED / WAITLISTED / SOLD_OUT / EXPIRED / CANCELLED）。
- Token v2 加上 `issuedAt`、`tokenVersion`；資料庫只存 token hash。
- 逾時遞補用背景工作（Worker）執行，和庫存更新在同一個交易裡完成。
- 排序批次的 Merkle Root 放進 Outbox 等待上鏈（M10）。
- API：PRD §26.3。

| 新增 |
|---|
| `packages/allocation/src/repositories/prisma.ts`、`apps/api/src/routes/fastpass.ts`、`apps/api/src/workers/reservation-expiry.ts`、`apps/api/test/fastpass.concurrency.test.ts` |

**驗收**（PRD §32.2、Demo A）：
- [ ] **在真實 PostgreSQL 上**，120 個併發請求搶 10 張票，0 超賣。
- [ ] 開賣前請求被拒絕；同一個 Idempotency Key 重送不會多拿名額。
- [ ] 竄改 Token 會被拒絕；付款逾時會遞補下一位。

---

### M7｜LuckyDraw 正式化（演算法 v1.1.0）

- 抽籤狀態機（PRD 附錄 A.4）與 `lottery_runs`、`lottery_results` 表。
- v1.1.0：Seed／Merkle 加上 Domain Separation、`waitlistQuota`、四種取消狀態、Bundle 格式對齊附錄 A.6。
- Merkle Proof 產生與驗證、`GET /lottery/proof/:participantId`。
- drand：建立活動時固定未來 Round（依 Seed Commitment 時間與 drand 週期計算），用官方 `drand-client` 或 `@noble/curves` 驗證 BLS 簽章；記錄網路 chain hash、Round、隨機值、簽章、取得時間。驗證失敗時進入 `CANCELLED_INVALID_BEACON`。
- CLI 支援 v1.0.0 與 v1.1.0，並可以選擇比對鏈上 Root。
- API：PRD §26.4（鎖定、執行只有授權服務可以呼叫）。

| 新增 | 修改 |
|---|---|
| `packages/lottery/src/v1_1/**`、`packages/lottery/src/merkle-proof.ts`、`packages/lottery/src/beacon/drand.ts`、`apps/api/src/routes/lottery.ts`、`apps/api/src/services/lottery.ts`、`packages/lottery/test/**`、`cli/fairdrop-verify.ts` | `poc/lottery/verify-cli.ts` 保持不變；新 CLI 另外建立 |

**驗收**（PRD §32.4、Demo C）：
- [ ] 500 人、100 正取、50 候補的結果，用 CLI 重算完全相同。
- [ ] 用真實 drand Round 驗證簽章成功；把簽章改掉一個 byte 就失敗。
- [ ] 四種取消狀態各有測試。
- [ ] 每個參與者的 Merkle Proof 都能驗證；舊的 v1.0.0 Bundle 仍然 PASS。

---

### M8｜Hybrid 整合

- Lottery Pool 的候選名單改成來自 M7 的抽籤結果；**中籤者要付款才發票**。
- 名單鎖定前回流 → 重新建立 Root；名單鎖定後回流 → 進入事先公告的候補流程（PRD §8.4）。
- 抽籤候補依順位遞補。
- 每次分配池變動都寫 audit log。

| 修改 / 新增 |
|---|
| `packages/allocation/src/hybrid.ts`、`apps/api/src/services/hybrid.ts`、`apps/api/test/hybrid.test.ts` |

**驗收**（PRD §32.3、Demo B）：
- [ ] 70+30、2 張逾時回流成 32 張抽籤名額，最後總數剛好 100。
- [ ] FastPass 已付款者不在抽籤名單內；名單鎖定後不能偷偷修改。

---

### M9｜訂單、Mock Payment、票券、QR、官方轉讓

- 訂單狀態機（附錄 A.2）、payments 表、Idempotency、模擬退款；所有付款頁面顯示「**Demo 模擬付款，不會產生真實金錢交易。**」
- 付款成功 → 發票，使用同一個交易或 Outbox 保持一致（PRD §14.4）。
- 票券狀態 VALID / USED / REVOKED / EXPIRED / TRANSFERRED；QR 使用**獨立的** HMAC Secret、記錄 Nonce、檢查掃描端所屬活動；寫入 check_ins。
- 轉讓兩步驟（提出 → 接受）、次數上限、截止時間、transfers 歷史。
- API：PRD §26.5、§26.6。

| 新增 |
|---|
| `packages/ticketing/src/{orders.ts,payments.ts,tickets.ts,qr.ts,transfers.ts}`、`apps/api/src/routes/{orders.ts,tickets.ts,check-in.ts,transfers.ts}`、`apps/api/test/{payment,checkin,transfer}.test.ts` |

**驗收**（PRD §32.5、Demo D/E/F）：
- [ ] 前端不能偽造 SUCCESS；同一訂單不能付兩次。
- [ ] 在 PostgreSQL 上 10 個掃描端同時掃同一張票，只有 1 筆成功。
- [ ] 轉讓後舊 QR 失效；已核銷的票不能轉讓。

---

### M10｜鏈上服務與 Outbox

- `blockchain_records` 與 Outbox：每筆寫入有冪等鍵；狀態 QUEUED → SUBMITTED → PENDING → CONFIRMED / FAILED / TIMEOUT；重試上限。
- 透過 SDK 的 `deployEvmContract`、`executeEvmContract`、`queryEvmContract` 寫入與讀取。
- API：PRD §26.7。
- 開發時用本地 EVM 節點做整合測試，**資料一律標示 `network=LOCAL`，不能出現在 Testnet 證據或 UI 的已確認狀態中**。

| 新增 |
|---|
| `apps/api/src/services/chain.ts`、`apps/api/src/workers/outbox.ts`、`apps/api/src/routes/blockchain.ts`、`apps/api/test/chain.outbox.test.ts` |

**驗收**（PRD §27.7）：
- [ ] 送出交易時顯示 Pending，確認後才顯示 Confirmed。
- [ ] RPC 中斷、交易失敗、逾時各自有正確狀態；重試不會重複寫入。

---

### M11｜ME EVM Testnet 真實部署 ⛔ BLOCKED（等待 Testnet MEC）

- 重新核對 RPC、Chain ID、Explorer。
- 新的 `scripts/deploy-testnet.v1.ts`：沒有設定部署私鑰就直接停止（不再建立臨時錢包）；部署 Registry v1 與 Ticket721 v1；執行 `registerEvent`、`commitLottery` 或 `setParticipantRoot`、`consumeAttestation`；讀回比對。
- `scripts/verify-deployment.ts`：只讀取，比對合約 bytecode 與預期資料。
- 證據寫入 `evidence/deploy/<UTC>.json`；原本的 `scripts/deploy-testnet.ts` 與 `poc/evm-deploy-evidence.json` 保留不動。
- 部署私鑰只放在本機 `.env`，**不會要求你在對話中貼出私鑰或助記詞**。

**驗收**（PRD §24.5、§32.6、Demo G）：
- [ ] 真實合約地址、交易 Hash、區塊高度、Explorer 連結。
- [ ] 鏈上讀出的資料與寫入的一致。
- [ ] 更新技術驗證報告 Gate C 狀態。

---

### M12｜前端（Next.js + Tailwind）

- `apps/web`：PRD §28.2 的 26 個頁面，依序：
  1. 錢包登入、ME ID 狀態、活動列表、活動詳細頁。
  2. FastPass 排隊頁、抽籤報名／結果頁、公開驗證頁（可下載 Bundle）。
  3. 付款頁、我的票券（QR）、我的訂單、驗票掃描頁。
  4. 主辦方頁面（M13）、管理員頁面（M13）。
- 前端只呼叫自己的後端 API，不直接連 RPC。
- PRD §28.3 的所有狀態（查詢中、成功、未綁定、錯誤、服務中斷、Pending/Confirmed/Failed、QR 有效／已使用／失效）都要有畫面。

**驗收**：
- [ ] PRD §34.7「完整售票流程」與「完整抽籤流程」可以在瀏覽器中走完。
- [ ] 沒有 Mixed Content 錯誤；前端程式碼搜尋不到任何 Secret。

---

### M13｜主辦方後台、管理員後台、通知、統計

- 主辦方 Dashboard、參與者／抽籤／票券管理、統計匯出（PRD §18）。
- 管理員：使用者、主辦方審核、活動審核、系統紀錄、Attester 管理（PRD §20）。
- 站內通知與 Toast（PRD §22 MVP 範圍）。

**驗收**（PRD §32.7）：
- [ ] 主辦方看得到訂單、票券、抽籤狀態。
- [ ] 管理員**沒有任何介面**可以修改已鎖定的 Seed、Root 或抽籤結果。

---

### M14｜整合測試、Demo 與文件

- E2E 測試（Playwright）、PostgreSQL 併發與負載測試、權限與安全測試。
- Demo 種子資料：`FAIRDROP LIVE 2026`（Demo A～G）。
- README、操作手冊、架構圖、API 文件、最終狀態清單（已完成／Blocked／未完成／未測試，PRD §34.6）。

**驗收**：
- [ ] PRD §32 所有勾選項目都有對應的測試或證據；做不到的項目明確標示 BLOCKED。

---

### M15｜AI 功能（P2，選做）

- 活動建立檢查助手、異常行為提示（PRD §21）。AI 只能給建議，不能決定中籤、排序或取消票券。

---

## 5. 預計修改的既有檔案總表

| 既有檔案 | 處理方式 | 階段 |
|---|---|---|
| `package.json`、`tsconfig.json`、`vitest.config.ts`、`.gitignore` | 修改 | M0、M1 |
| `.env.example` | 新增欄位，不刪除既有欄位 | M3、M4 |
| `README.md` | 更新為產品說明，PoC 說明移到 `docs/POC_README.md` | M0、M14 |
| `src/lottery/engine.ts`、`src/fastpass/engine.ts` | 改成轉接檔（PoC 行為不變） | M1 |
| `contracts/FairDropProofRegistry.sol`、`contracts/FairDropTicket721.sol` | 改版成 v1；舊版封存 | M2 |
| `contracts/compile.ts` | 加入 OpenZeppelin import 解析 | M2 |
| `contracts/test/fairdrop.test.ts` | 封存到 `contracts/archive/poc-v0/test/` | M2 |
| `docs/ME_TECH_VERIFICATION_REPORT.md` | 只在取得真實部署證據後**追加**新章節 | M11 |
| `poc/**`（含所有 `latest-evidence.json`）、`poc/evm-deploy-evidence.json`、`scripts/deploy-testnet.ts`、`FairDrop_MetaEarth_Technical_Verification_Checklist.md`、`docs/FairDrop_PRD_v2.0.md`、`docs/ME_OFFICIAL_QUESTIONS.md` | **不修改** | — |

---

## 6. 目前技術阻礙

| # | 阻礙 | 擋住什麼 | 解法／負責人 |
|---|---|---|---|
| B1 | Testnet MEC 餘額為 0，沒有自助水龍頭 | M11、PRD Gate C、§32.6、Demo G | 團隊確認後寄出 `ME_OFFICIAL_QUESTIONS.md`（**由團隊寄出**） |
| B2 | 本機沒有 PostgreSQL / Docker / Redis | M3 之後所有需要資料庫的階段 | 決策 D3（需要你安裝或提供雲端資料庫連線） |
| B3 | 根目錄不是 Git Repo | M0 的版本保護 | 決策 D7 |
| B4 | SDK 的 Hub 端點寫死在 `vendor/.../src/config/define.ts`，公開設定只能覆寫 EVM RPC | PRD §17.2「端點不可寫死」 | 不改 SDK。Adapter 啟動時檢查 SDK 內建端點與環境變數回傳的 Network ID 是否一致，不一致就拒絕啟動；若官方提供可設定的版本再切換。需要你確認這個做法 |
| B5 | `meta-earth-js-sdk` 沒有發布到 npm，建置需要 `--legacy-peer-deps` | 新環境重建 | M0 的 `setup-sdk.ps1` |
| B6 | 官方第三方 ME ID 登入流程、DID／KYC 欄位定義未確認 | M4 資格政策、D8 登入範圍 | 先用設定值，等官方回覆 |
| B7 | 官方沒有 VRF；drand 要從後端連到外部網路 | M7 | 使用 drand，並標示為外部服務 |
| B8 | EVM RPC 只有 HTTP | 前端不能直接連鏈 | 全部走後端（已是設計方向） |
| B9 | 沙箱限制：沙箱內啟動的開發伺服器只能在同一個命令中存取；安裝套件需要連網權限 | M12 開發時的瀏覽器預覽 | 開發伺服器要在沙箱外啟動，由你在本機開啟 |
| B10 | 不可能取得 500 個真實 ME ID 做 Demo | Demo C | 使用標示為 `DEMO` 的模擬身分 |
