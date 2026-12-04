# FairDrop × Meta Earth 技術驗證 PoC (`fairdrop-me-poc`)

本專案依據 [`FairDrop_MetaEarth_Technical_Verification_Checklist.md`](./FairDrop_MetaEarth_Technical_Verification_Checklist.md) 實作並執行分段技術驗證（PoC），在進入完整產品開發前先驗證 Meta Earth 官方 SDK、ME Hub / EVM Testnet、ME ID 查詢、EVM Solidity 合約、可獨立重算的公平抽籤與高併發購票防超賣機制。

## 目錄結構與交付檔案對照

| 路徑 | 用途 |
|---|---|
| [`docs/ME_TECH_VERIFICATION_REPORT.md`](./docs/ME_TECH_VERIFICATION_REPORT.md) | 完整技術驗證報告（含 PASS / FAIL / BLOCKED 狀態、UTC 時間戳、脫敏終端輸出與 Go/No-Go 結論） |
| [`docs/ME_OFFICIAL_QUESTIONS.md`](./docs/ME_OFFICIAL_QUESTIONS.md) | 整理給官方技術支援（`devsupport@mec.me`）的待確認問題與測試代幣申請單（**僅備妥單一檔案，未對外寄出**） |
| [`poc/me-sdk-smoke-test/index.ts`](./poc/me-sdk-smoke-test/index.ts) | SDK 初始化、ME Hub Testnet 端點比對、EVM JSON-RPC (`eth_chainId` / `eth_blockNumber`) 驗證 |
| [`poc/identity-query/index.ts`](./poc/identity-query/index.ts) | ETH-derived `me1` 錢包建立、`me1` ↔ `0x` 地址轉換、`getMeIdByAddress` / `getMeIdByDid` / `getMeIdBySubAccount` 實測 |
| [`contracts/FairDropProofRegistry.sol`](./contracts/FairDropProofRegistry.sol) | 最小證明登錄與後端 Attester Nullifier 防重入 Solidity 合約 |
| [`contracts/FairDropTicket721.sol`](./contracts/FairDropTicket721.sol) | 受控官方轉讓 ERC-721 / MRC-721 票券 PoC 合約（核銷/撤銷/過期鎖定轉讓） |
| [`contracts/test/fairdrop.test.ts`](./contracts/test/fairdrop.test.ts) | Solidity 編譯與記憶體內 EVM (`@ethereumjs/evm`) 全狀態轉換單元測試 |
| [`scripts/deploy-testnet.ts`](./scripts/deploy-testnet.ts) | 使用官方 SDK 部署並讀寫 `FairDropProofRegistry` 之 EVM Testnet 腳本 |
| [`src/lottery/engine.ts`](./src/lottery/engine.ts) & [`poc/lottery/verify-cli.ts`](./poc/lottery/verify-cli.ts) | Commit-Reveal + 公開隨機信標 + Canonical Merkle Root 公平抽籤核心與第三方獨立驗證 CLI |
| [`src/fastpass/engine.ts`](./src/fastpass/engine.ts) & [`poc/fastpass/fastpass.test.ts`](./poc/fastpass/fastpass.test.ts) | FastPass 併發防超賣、Hybrid 雙池不變量、Mock Payment 與原子 QR 驗票測試 |
| [`.env.example`](./.env.example) | 環境變數範本（嚴格分離 Hub 與 EVM Chain ID / RPC，不含任何私鑰） |

## 快速重現測試步驟

> **重要實測發現**：`meta-earth-js-sdk` 目前在公開 npm registry 尚無已發布版本（執行 `npm install meta-earth-js-sdk` 會回傳 `ENOVERSIONS`）。本 PoC 透過官方 GitHub 儲存庫（`https://github.com/openmetaearth/meta-earth-js-sdk`）於本地建置後連結驗證。

```powershell
# 1. 若尚未準備官方 SDK 本地建置：
git clone https://github.com/openmetaearth/meta-earth-js-sdk.git vendor/meta-earth-js-sdk
npm.cmd install --legacy-peer-deps --prefix vendor/meta-earth-js-sdk
npm.cmd run build --prefix vendor/meta-earth-js-sdk

# 2. 安裝本 PoC 依賴並連結本地建置之官方 SDK
npm.cmd install

# 3. TypeScript 型別檢查
npm.cmd run typecheck

# 4. 執行全套單元與併發測試（合約 EVM 狀態轉換、抽籤 100 次重現、FastPass 120 併發、Hybrid、QR 驗票）
npm.cmd test

# 5. 執行網路與 SDK 實測腳本（需連網）
npm.cmd run poc:smoke
npm.cmd run poc:identity
npm.cmd run deploy:testnet

# 6. 產生並執行第三方獨立抽籤驗證 CLI
npx.cmd tsx poc/lottery/verify-cli.ts --generate-demo
npx.cmd tsx poc/lottery/verify-cli.ts poc/lottery/sample-public-bundle.json
```

## 安全原則

- 僅使用臨時專用測試錢包，絕不輸出或儲存助記詞（mnemonic）與私鑰（privateKey）於 Git、Log 或報告中。
- 鏈上合約僅儲存 `bytes32` 雜湊摘要與去識別化活動專用 `nullifier`，絕不將原始 DID、姓名、Email、電話或 QR Token 上鏈。
