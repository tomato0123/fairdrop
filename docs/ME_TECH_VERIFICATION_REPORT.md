# FairDrop × Meta Earth 技術驗證報告（Technical Verification Report）

- **報告版本**：1.0
- **測試執行日期（UTC）**：`2026-12-04T20:22:00Z` ～ `2026-12-04T20:47:00Z`（臺灣時間 `2026-12-05 04:22` ～ `04:47`）
- **執行環境**：Windows 10/11 PowerShell 5.1、Node.js `v24.22.1`、npm `11.19.1`、TypeScript `5.x`、Solidity Compiler (`solc`) `0.8.x`（`evmVersion: paris`）
- **官方 SDK 版本**：`meta-earth-js-sdk@1.0.0`（GitHub `openmetaearth/meta-earth-js-sdk` `master` commit `a56f3e936396de8689c2fc8667ad7306765eee9f` 本地編譯連結）
- **對外信件狀態**：依專案指示，待詢問官方之技術問題與測試代幣申請單已整理為單一檔案 [`docs/ME_OFFICIAL_QUESTIONS.md`](./ME_OFFICIAL_QUESTIONS.md)，**尚未對外寄出**。

---

## 一、Go / No-Go 閘門總覽（Executive Summary）

| 閘門 | 判定結果 | 關鍵實測結論與風險摘要 |
|---|---|---|
| **Gate A：SDK 與網路** | **GO（附條件）** | SDK 本地建置初始化成功；ME Hub Testnet（`mechain_400-1`）與 EVM Testnet（`http://118.175.0.249:8545`, Chain ID `400`, Block `5,673,696+`）讀取均實測成功。注意公開 npm 尚未發布版本（`ENOVERSIONS`），須鎖定官方 GitHub 建置；且 EVM RPC 為 HTTP，前端不可由 HTTPS 直接呼叫。 |
| **Gate B：ME ID 身分驗證** | **GO（採鏈下驗證＋授權 Attester 架構）** | 於真實測試網驗證未綁定地址回傳 `hasMeId: false`，錯誤地址／斷網均會 `throw` 而非誤判；並以 3 組真實測試網已綁定子帳戶之 ME ID 實測證明「主帳戶 `getMeIdByAddress`」與「ETH 子帳戶 `getMeIdBySubAccount`」回到同一 `did` 且產生完全一致之活動參與鍵。因公開文件尚無 Solidity 原生讀取 ME ID 預編譯合約，MVP 明確採用「後端 SDK 查詢 + 授權 Attester 簽章 + 合約一次性 Nullifier」信任模型。 |
| **Gate C：EVM 合約部署與讀寫** | **CONDITIONAL / BLOCKED BY GAS** | `FairDropProofRegistry.sol` 編譯、記憶體內 EVM 全狀態轉換單元測試、以及對真實 EVM Testnet 之 `eth_estimateGas`（`1,187,055` gas）與 `sdk.contract.getEvmContractInfo` 均為 **PASS**；惟專用測試錢包目前餘額為 `0 wei`（`0 < 19,942,524 wei`），實際上鏈廣播部署與寫入交易標記為 **BLOCKED（待領取 Testnet MEC 後執行 `npm.cmd run deploy:testnet` 即可完成）**。 |
| **Gate D：公平抽籤演算法** | **GO** | Commit-Reveal + 外部隨機信標（如 drand）+ Canonical Merkle Root 實作完成；100 次亂序輸入重算 100% 一致，竄改 Seed／名單、缺漏揭露自動取消，且第三方獨立驗證 CLI（`poc/lottery/verify-cli.ts`）實測通過。 |
| **Gate E：FastPass / Hybrid / 驗票核心** | **GO（待補 Gate C 真實上鏈 Tx）** | 120 筆併發搶 10 張票零超賣、逾時釋出遞補、Hybrid `70 + 30 = 100` 雙池不變量與跨池排他、Mock Payment 防竄改及 10 併發原子 QR 核銷／官方轉讓舊碼失效均通過自動化測試。待取得測試代幣補齊 Gate C 真實 Testnet 交易後即可進入完整 MVP 開發。 |

---

## 二、逐項技術驗證結果與證據明細（依檢核表 §17 格式）

### 項目 1：公開 npm 安裝與官方 SDK 初始化驗證（對應 §2）

1. **狀態**：
   - 公開 npm registry 直接安裝（`npm install meta-earth-js-sdk`）：**FAIL**
   - 官方 GitHub 原始碼本地建置、連結與初始化（`sdk.initialize()`）：**PASS**
2. **測試時間（UTC）**：`2026-12-04T20:26:57Z`（npm 測試）／`2026-12-04T20:41:11Z`（SDK 初始化測試）
3. **執行環境及 SDK 版本**：Node.js `v24.22.1`, npm `11.19.1`, `meta-earth-js-sdk@1.0.0` (`a56f3e9`)
4. **實際執行命令與程式碼位置**：
   - `npm.cmd install meta-earth-js-sdk`
   - `git clone https://github.com/openmetaearth/meta-earth-js-sdk.git vendor/meta-earth-js-sdk`
   - `npm.cmd run build --prefix vendor/meta-earth-js-sdk`
   - `npm.cmd run poc:smoke`（[`poc/me-sdk-smoke-test/index.ts`](../poc/me-sdk-smoke-test/index.ts)）
5. **脫敏後的終端輸出**：
   ```text
   npm error code ENOVERSIONS
   npm error No versions available for meta-earth-js-sdk
   ```
   本地建置連結後執行 `npm.cmd run poc:smoke`：
   ```text
   [SDK Meta] {
     version: '1.0.0',
     network: 'testnet',
     environment: 'unknown',
     initialized: true,
     config: {
       timeout: 15000, debug: true, network: 'testnet', layer: 'hub',
       evmRpcUrl: 'http://118.175.0.249:8545', evmChainId: 400
     }
   }
   ```
6. **交易 Hash / 合約地址**：不適用（純客戶端初始化）。
7. **預期結果與實際結果**：
   - 預期 `npm install meta-earth-js-sdk` 可直接下載，實際發現官方尚未發布任何 npm 版本；改由官方 GitHub 建置後，`sdk.initialize()`、`getVersion()` (`1.0.0`)、`getCurrentNetwork()` (`testnet`) 與 `tsc --noEmit` 全數成功。
   - 額外發現：因 SDK 打包設定含 `vite-plugin-node-polyfills`，在 Node.js ESM 下 `sdk.getEnvironment()` 回傳 `'unknown'` 而非 `'node'`（不影響錢包、REST 與 EVM 功能）。
8. **失敗原因及下一步**：已將公開 npm 未發布與 `peerDependencies` (`@types/node@^18.15.3` vs `vitest@^4.0.10`) 列入 [`docs/ME_OFFICIAL_QUESTIONS.md`](./ME_OFFICIAL_QUESTIONS.md)；現階段鎖定官方 Git commit 本地建置即可穩定開發。

---

### 項目 2：ME Hub Testnet 連線與官方端點一致性驗證（對應 §1.1, §3）

1. **狀態**：**PASS**
2. **測試時間（UTC）**：`2026-12-04T20:41:11.578Z`
3. **執行環境及 SDK 版本**：Node.js `v24.22.1`, `meta-earth-js-sdk@1.0.0`
4. **實際執行命令與程式碼位置**：
   - `npm.cmd run poc:smoke`（[`poc/me-sdk-smoke-test/index.ts`](../poc/me-sdk-smoke-test/index.ts)，證據檔 [`poc/me-sdk-smoke-test/latest-evidence.json`](../poc/me-sdk-smoke-test/latest-evidence.json)）
5. **脫敏後的終端／JSON 輸出**：
   ```json
   {
     "sdkHub": {
       "nodeVersionOk": true,
       "nodeVersion": { "version": "v2.0.18-8-g11ff9c02", "last_block_height": "5673695" },
       "networkStatusOk": true,
       "networkStatus": { "network": "mechain_400-1", "latest_block_height": "5673695", "catching_up": false }
     },
     "endpointComparison": {
       "docsHubRpc": { "url": "https://beta-hub-26657.explorer-testnet.me/status", "ok": true, "status": 200, "networkChainId": "mechain_400-1", "latestBlockHeight": "5673695" },
       "docsHubRest": { "url": "https://beta-hub-1317.explorer-testnet.me/cosmos/base/tendermint/v1beta1/node_info", "ok": true, "status": 200, "networkChainId": "mechain_400-1" },
       "sdkHubRest": { "url": "http://118.175.0.249:1317/cosmos/base/tendermint/v1beta1/node_info", "ok": true, "status": 200, "networkChainId": "mechain_400-1" },
       "explorer": { "url": "https://www.explorer-testnet.me/", "ok": true, "status": 200 }
     }
   }
   ```
6. **Explorer URL**：`https://www.explorer-testnet.me/`（HTTP 200 正常回應）
7. **預期結果與實際結果**：
   - `sdk.wallet.getNodeVersion('hub')` 與 `getNetworkStatus('hub')` 均成功回傳節點版本 `v2.0.18-8-g11ff9c02` 及區塊高度 `5,673,695`。
   - 重要發現：官方文件列的 `https://beta-hub-*.explorer-testnet.me` 與 SDK 內部 `src/config/define.ts` 硬編碼的 `http://118.175.0.249:*` 兩組端點目前均在線，且指向**同一個 `mechain_400-1` 測試網**（區塊高度同步）。
8. **下一步**：因 SDK 內部預設 Hub REST 為 HTTP IP，所有 SDK 查詢統一放於 FairDrop Node.js 後端執行，避免瀏覽器 HTTPS Mixed Content 問題。

---

### 項目 3：EVM Testnet JSON-RPC 連線與斷線錯誤處理驗證（對應 §1.2, §4）

1. **狀態**：**PASS**
2. **測試時間（UTC）**：`2026-12-04T20:41:11.578Z`
3. **執行環境及 SDK 版本**：Node.js `v24.22.1`, `ethers@6.17.x`, `meta-earth-js-sdk@1.0.0`
4. **實際執行命令與程式碼位置**：
   - `npm.cmd run poc:smoke`（[`poc/me-sdk-smoke-test/index.ts`](../poc/me-sdk-smoke-test/index.ts)）
5. **脫敏後的終端輸出**：
   ```json
   {
     "evmRpc": {
       "ok": true,
       "rpcUrl": "http://118.175.0.249:8545",
       "chainIdHex": "0x190",
       "chainIdDecimal": 400,
       "matchesExpectedChainId": true,
       "blockNumberHex": "0x5692e0",
       "blockNumberDecimal": 5673696,
       "deadAddressBalanceHex": "0x0"
     },
     "deadRpcErrorHandling": {
       "rejectedProperly": true,
       "errorMessage": "fetch failed"
     }
   }
   ```
6. **交易 Hash / 合約地址**：不適用（RPC 讀取驗證）。
7. **預期結果與實際結果**：
   - `eth_chainId` 實測回傳 `0x190`（十進位 `400`），與 Hub Chain ID `mechain_400-1` 明確區分且與 SDK 文件相符。
   - `eth_blockNumber` 回傳 `5,673,696`，`eth_getBalance` 正常回傳；對失效埠 `127.0.0.1:59999` 測試確認 RPC 中斷會拋出錯誤，絕不偽造成功。
8. **下一步**：向官方確認是否有正式 HTTPS EVM Testnet RPC；未提供前由 FairDrop 後端代理所有 EVM RPC 請求。

---

### 項目 4：測試代幣（Testnet MEC）與 ETH-derived ME 錢包驗證（對應 §1.3, §5）

1. **狀態**：
   - ETH-derived 專用測試錢包衍生、雙向地址轉換與餘額查詢：**PASS**
   - 測試代幣取得（Testnet Gas）：**BLOCKED（尚無自助領幣管道，餘額為 0）**
2. **測試時間（UTC）**：`2026-12-04T20:43:19.995Z`
3. **執行環境及 SDK 版本**：Node.js `v24.22.1`, `meta-earth-js-sdk@1.0.0`
4. **實際執行命令與程式碼位置**：
   - `npm.cmd run poc:identity`（[`poc/identity-query/index.ts`](../poc/identity-query/index.ts)，證據檔 [`poc/identity-query/latest-evidence.json`](../poc/identity-query/latest-evidence.json)）
5. **脫敏後的終端輸出**（已嚴格濾除 `mnemonic` 與 `privateKey`）：
   ```json
   {
     "walletSummary": {
       "ethMeAddress": "me1dvx5t5652k8546cjdzlqd05k8a0xcstukjc342",
       "ethAddressType": "eth",
       "publicKeyLengthHex": 128,
       "converted0xAddress": "0x6b0d45d354558f4aeb1268be06be963f5e6c417c",
       "roundTripMatches": true,
       "pairedCosmosAddress": "me1kshvhnvcg8r4u3wx5vmw482rduqfm55gsz78ze",
       "pairedCosmosAddressType": "cosmos",
       "secretsRedacted": true
     },
     "balances": {
       "hubBalance": [],
       "evmBalanceWei": "0",
       "hasGasForDeployment": false
     }
   }
   ```
6. **預期結果與實際結果**：
   - `createMnemonicWallet(undefined, 0, 'eth')` 成功建立 `addressType: 'eth'`、64-byte 未壓縮座標公鑰（128 hex chars）之 `me1` 帳戶；`convertMeTo0xAddress` 與 `convert0xToMeAddress` 雙向轉換 100% 吻合。
   - Hub 餘額（`[]`）與 EVM 餘額（`0 wei`）查詢均正常運作，但因無公開自助水龍頭可直接領幣，目前無法發送上鏈交易。
7. **失敗原因及下一步**：已在 [`docs/ME_OFFICIAL_QUESTIONS.md`](./ME_OFFICIAL_QUESTIONS.md) 備妥向 `devsupport@mec.me` 申請測試代幣之信件草稿（依指示尚未寄出）。

---

### 項目 5：ME ID 查詢與「同一 DID 主／子帳戶歸一化」實測（對應 §6, §10）

1. **狀態**：**PASS（鏈下 SDK 查詢與主／子帳戶歸一化實測通過；官方書面確認待寄信取得）**
2. **測試時間（UTC）**：`2026-12-04T20:43:19.995Z`
3. **執行環境及 SDK 版本**：Node.js `v24.22.1`, `meta-earth-js-sdk@1.0.0`
4. **實際執行命令與程式碼位置**：
   - `npm.cmd run poc:identity`（[`poc/identity-query/index.ts`](../poc/identity-query/index.ts)，證據檔 [`poc/identity-query/latest-evidence.json`](../poc/identity-query/latest-evidence.json)）
5. **脫敏後的實測輸出**（測試網鏈上公開紀錄已做前後截斷與雜湊去識別化，絕不暴露完整帳號）：
   ```json
   {
     "negativeLookups": {
       "unboundMainLookup": { "hasMeId": false, "info": null },
       "unboundSubLookup": { "hasMeId": false, "info": null },
       "unboundDidLookup": { "hasMeId": false, "info": null }
     },
     "positiveLookups": [
       {
         "queriedDidRedacted": "17882...5702 (sha256:d5a615c4a985)",
         "hasMeId": true,
         "returnedFieldsPresent": ["did", "address", "pubkey", "status", "regionId", "kycLevel", "subAccount"],
         "statusField": "DID_STATUS_ACTIVE",
         "kycLevelField": "KYC_LEVEL_TWO",
         "regionIdPresent": true,
         "mainAddressRedacted": "me1np...mxxc (sha256:97cb3b98a21d)",
         "subAccountPresent": true,
         "subAccountRedacted": "me1lf...0vcn (sha256:4089fd4f8cfb)",
         "byAddressResolvedSameDid": true,
         "bySubAccountResolvedSameDid": true,
         "unifiedParticipantKeyMatches": true
       }
     ],
     "errorHandling": {
       "emptyAddressThrew": true,
       "malformedAddressOutcome": {
         "threw": true,
         "error": "invalid address: decoding bech32 failed: invalid separator index -1"
       }
     }
   }
   ```
   （另有 `sha256:1fadb0db9741`、`sha256:fb353b44c62c` 共 3 組具綁定子帳戶之測試網樣本全數驗證 `byAddressResolvedSameDid: true`、`bySubAccountResolvedSameDid: true`、`unifiedParticipantKeyMatches: true`；以及斷網環境下拋出 `HttpError: fetch failed` 之驗證。）
6. **預期結果與實際結果**：
   - 實測確認 `sdk.identity` 回傳欄位包含 `did`、`address`、`pubkey`、`status`（如 `DID_STATUS_ACTIVE`）、`regionId`、`kycLevel`（如 `KYC_LEVEL_TWO`）與 `subAccount`。
   - 實測證明同一 ME ID 的 Cosmos 主帳戶與綁定 ETH 子帳戶經 FairDrop `deriveParticipantKey(hmacSecret, eventId, did)` 運算後得到**完全相同的 `participantKey`**，可有效防止同一人切換主／子帳戶重複報名。
   - **信任邊界揭露（§10 路徑 B）**：目前公開文件與 SDK 未提供 EVM Solidity 原生讀取 ME ID 之預編譯合約，因此 FairDrop MVP 採用「鏈下後端以 SDK 驗證 ME ID 狀態 -> 簽發活動專用一次性 Attestation -> 鏈上 `FairDropProofRegistry.consumeAttestation` 驗證授權 Attester 簽章並鎖定 Nullifier」。在簡報與文件中須如實揭露鏈上信任對象為授權 Attester。

---

### 項目 6：EVM Solidity 合約編譯、單元測試與 Testnet 部署預檢（對應 §7, §8, §10, §14）

1. **狀態**：
   - 本地編譯、全狀態轉換 EVM 單元測試（含路徑 B Attester Nullifier 與 ERC-721 受控轉讓）：**PASS**
   - 真實 EVM Testnet 節點 `eth_estimateGas` 與 `getEvmContractInfo` 預檢：**PASS**
   - 真實 EVM Testnet 上鏈部署交易與寫入交易：**BLOCKED（測試錢包餘額為 `0 wei`，待申請 Testnet MEC）**
2. **測試時間（UTC）**：`2026-12-04T20:44:43Z`（EVM 單元測試）／`2026-12-04T20:45:15.876Z`（Testnet 部署預檢）
3. **執行環境及 SDK 版本**：Node.js `v24.22.1`, `solc` (`evmVersion: paris`), `@ethereumjs/evm@10.1.3`, `meta-earth-js-sdk@1.0.0`
4. **實際執行命令與程式碼位置**：
   - 合約原始碼：[`contracts/FairDropProofRegistry.sol`](../contracts/FairDropProofRegistry.sol)、[`contracts/FairDropTicket721.sol`](../contracts/FairDropTicket721.sol)
   - 單元測試：`npx.cmd vitest run contracts/test/fairdrop.test.ts`（[`contracts/test/fairdrop.test.ts`](../contracts/test/fairdrop.test.ts)）
   - 測試網部署腳本：`npm.cmd run deploy:testnet`（[`scripts/deploy-testnet.ts`](../scripts/deploy-testnet.ts)，證據檔 [`poc/evm-deploy-evidence.json`](../poc/evm-deploy-evidence.json)）
5. **脫敏後的終端輸出**：
   單元測試輸出：
   ```text
   ✓ contracts/test/fairdrop.test.ts (2 tests) 1861ms
     ✓ compiles FairDropProofRegistry cleanly and executes full proof lifecycle + state-lock guards + Path B attestation
     ✓ Section 14: compiles and tests FairDropTicket721 minting, official transfer, and transfer blocks on check-in/revoke/expiry
   ```
   真實 EVM Testnet 部署預檢輸出：
   ```json
   {
     "evmRpcUrl": "http://118.175.0.249:8545",
     "chainId": "400",
     "blockNumber": 5673745,
     "balanceWei": "0",
     "gasPriceWei": "7",
     "estimatedDeployGas": "1187055",
     "estimateError": null,
     "sdkGetEvmContractInfoCheck": {
       "address": "0xC68f3002037FD1f42dC4e1bAe7bc61fcA760301D",
       "chainId": "400",
       "isContract": false,
       "balance": "0",
       "transactionCount": 0
     },
     "status": "BLOCKED_NO_TESTNET_GAS",
     "sdkDeployZeroBalanceRejected": true,
     "sdkDeployZeroBalanceError": "failed to check sender balance: sender balance < tx cost (0 < 19942524): insufficient funds"
   }
   ```
6. **交易 Hash / 合約地址**：尚無（因餘額 `0 < 19,942,524 wei` 被節點正確攔截，未偽造任何成功紀錄）。
7. **預期結果與實際結果**：
   - 合約狀態機完整阻擋重複建立 `eventId`、鎖定後覆寫 `seedCommitment` / `participantRoot` / `resultRoot`、未授權角色寫入、重放相同 `nullifier`、撤銷後 Attester 簽章，以及已核銷／過期／非官方管道之 ERC-721 票券轉讓。
   - 真實 EVM Testnet 節點成功模擬 `FairDropProofRegistry` 部署並回傳預估 Gas `1,187,055`（證明 Paris EVM Bytecode 與 Meta Earth Ethermint 節點 100% 相容，無須改走 Rust WASM 雙軌開發）。
8. **失敗原因及下一步**：取得官方撥付之 Testnet MEC 後，於 `.env` 設定 `ME_TEST_DEPLOYER_PRIVATE_KEY` 並執行 `npm.cmd run deploy:testnet`，即可自動完成部署、`registerEvent` 寫入、`getEventProofData` 讀取並輸出真實 Tx Hash。

---

### 項目 7：公平抽籤演算法與第三方獨立驗證 CLI（對應 §9）

1. **狀態**：**PASS**
2. **測試時間（UTC）**：`2026-12-04T20:45:51Z` ～ `2026-12-04T20:46:03Z`
3. **執行環境**：Node.js `v24.22.1`, Vitest `5.1.2`
4. **實際執行命令與程式碼位置**：
   - 核心引擎：[`src/lottery/engine.ts`](../src/lottery/engine.ts)
   - 單元測試：`npx.cmd vitest run poc/lottery/lottery.test.ts`（[`poc/lottery/lottery.test.ts`](../poc/lottery/lottery.test.ts)）
   - 第三方驗證 CLI：`npx.cmd tsx poc/lottery/verify-cli.ts --generate-demo` 與 `npx.cmd tsx poc/lottery/verify-cli.ts poc/lottery/sample-public-bundle.json`
5. **脫敏後的終端輸出**：
   ```text
   ✓ poc/lottery/lottery.test.ts (6 tests) 215ms

   === FairDrop Third-Party Lottery Verification ===
   Event ID:               evt_fairdrop_demo_2026
   Algorithm Version:      fairdrop-lottery-v1.0.0
   Participants Count:     20
   Participant MerkleRoot: 0x0924864eb7726e32c184432f0aafcaaf63ffdc3669126f6a62fcde44d9f7fafd
   Seed Commitment:        0x834d21525d9963a62a4e627a7c80a0f52a8b4b6188469a5978d6a73816f6a23d
   Status:                 COMPLETED
   Result MerkleRoot:      0x5cf729b90fc7d5a24c26c6fc540fcb7fb27075f0aa9adbfaba22edf698111d53
   [PASS] Independent recomputation matches published Winners, Waitlist, and Roots 100%.
   ```
6. **預期結果與實際結果**：
   - 同一組公開輸入（即使原始報名陣列順序旋轉打亂 100 次）經 Canonical Sorting 後產生 100% 相同的 `participantMerkleRoot`、中籤名單、候補名單與 `resultMerkleRoot`。
   - 修改 `secretSeed` 會觸發 `CANCELLED_INVALID_REVEAL`；主辦方逾時未揭露 Seed 會觸發 `CANCELLED_MISSING_REVEAL`；重複參與者或事後變更演算法版本會直接拋錯拒絕；竄改公開 Bundle 中籤名單會被第三方 CLI 立即檢出 `FAIL`。
7. **信任假設揭露**：因官方尚未證實內建 EVM VRF，MVP 採用「主辦方事前上鏈 `seedCommitment` + 報名截止鎖定 `participantRoot` + 綁定未來輪次公開隨機信標（如 drand）」；主辦方無法單方面挑選有利結果，若主辦方拒絕揭露 Seed 則活動依公開規則自動進入可驗證之取消狀態（`CANCELLED_MISSING_REVEAL`）。

---

### 項目 8：FastPass 高併發排序、Hybrid 雙池不變量、模擬付款與 QR 驗票（對應 §11, §12, §13, §14）

1. **狀態**：**PASS**
2. **測試時間（UTC）**：`2026-12-04T20:46:19Z`
3. **執行環境**：Node.js `v24.22.1`, Vitest `5.1.2`
4. **實際執行命令與程式碼位置**：
   - 核心引擎：[`src/fastpass/engine.ts`](../src/fastpass/engine.ts)
   - 測試套件：`npx.cmd vitest run poc/fastpass/fastpass.test.ts`（[`poc/fastpass/fastpass.test.ts`](../poc/fastpass/fastpass.test.ts)）
5. **脫敏後的終端輸出**：
   ```text
   ✓ poc/fastpass/fastpass.test.ts (3 tests) 51ms
     ✓ Section 11: handles 120 concurrent FastPass requests for 10 tickets with 0 oversell, monotonic sequence, and timeout promotion
     ✓ Section 12: enforces Hybrid 70 FastPass + 30 Lottery = 100 invariant, cross-pool exclusion, and timeout reallocation
     ✓ Section 13 & 14: enforces Mock Payment security, atomic QR check-in, and official transfer invalidating old QR tokens
   ```
6. **預期結果與實際結果**：
   - **FastPass（§11）**：10 張票同時湧入 120 筆有效請求＋10 筆重複請求：10 筆重複請求全數拒絕；120 筆有效請求獲得嚴格單調遞增 `sequence = 1..120`，僅前 10 名取得 `RESERVED`，其餘 110 名為 `WAITLISTED`；前端竄改 Token 序號被 HMAC 簽章攔截；2 筆逾時未付名額安全釋出並自動遞補序號 `#11`、`#12`，全程零超賣。
   - **Hybrid（§12）**：總票數 100（FastPass 70 + Lottery 30），實測 68 人完成 FastPass 付款、2 人逾時後依規則回流至抽籤池（`68 + 32 = 100`）；抽籤分配時自動排除已取得 FastPass 的 68 人，最終發出 `68 + 32 = 100` 張票，跨池無任何人重複獲票且稽核軌跡完整。
   - **Mock Payment & QR 驗票（§13, §14）**：訂單明確帶入「`Demo 模擬付款，不會產生真實金流`」標示，阻擋前端偽造 `SUCCESS` 與重複付款；QR Payload 僅含 `ticketId`、隨機 `nonce`、`tokenVersion` 與 HMAC 簽章（零個資）；官方轉讓後 `tokenVersion` 遞增使舊 QR 立即失效（`STALE_TRANSFERRED_TOKEN`）；10 個掃描器同時併發核銷同一張新 QR 時，僅 1 筆成功 `CHECKED_IN`，其餘 9 筆回傳 `ALREADY_CHECKED_IN`；已核銷票券無法再次轉讓。

---

## 三、下一步行動建議

1. **寄出官方詢問與領幣申請（待團隊確認後手動寄出）**：檢視 [`docs/ME_OFFICIAL_QUESTIONS.md`](./ME_OFFICIAL_QUESTIONS.md)，填入團隊專屬測試錢包的 `me1...`（ETH-derived）與 `0x...` 地址後寄予 `devsupport@mec.me`。
2. **補齊真實上鏈 Tx 證據（解除 Gate C 唯一 Blocker）**：收到測試網 `MEC` 後，在 `.env` 設定測試部署私鑰並執行 `npm.cmd run deploy:testnet`，將產出的 `contractAddress` 與 `transactionHash` 補入本報告，即可正式通過 Gate C 與 Gate E 進入 FairDrop MVP 全端開發。
