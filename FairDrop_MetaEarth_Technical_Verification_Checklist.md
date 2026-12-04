# FairDrop｜Meta Earth 技術驗證實作清單

> 版本：1.0  
> 基準日期：2026-12-05  
> 用途：交給 AI Coding Agent / 開發者執行技術 PoC（Proof of Concept）  
> 目標：先確認 Meta Earth 官方 SDK、ME ID 與 ME Network 能否支援 FairDrop 的必要技術，再開始完整產品開發。

---

## 0. 本文件的使用規則

本文件將事項分為三種：

- `[官方文件有記載]`：官方文件或官方 SDK README 明確列出能力；仍須在目前測試網實際跑過。
- `[需實際驗證]`：文件有部分線索，但介面、權限、實際回傳或網路可用性仍須測試。
- `[自行開發]`：Meta Earth 提供底層區塊鏈或身分能力，但 FairDrop 的業務功能必須自行實作。

**不可把「文件有寫」等同「已經實際成功」。** 每一項只有在附上測試輸出、交易 Hash、合約地址、Explorer 連結或測試報告後，才能標記為完成。

### FairDrop 要驗證的核心

1. ME ID 查詢能否用於活動參與資格檢查。
2. 能否從官方 JS SDK 連上 ME Hub Testnet。
3. 能否建立 ETH-derived ME 帳戶並部署 EVM Solidity 合約。
4. 合約能否記錄活動設定 Hash、報名名單 Merkle Root、抽籤承諾及抽籤結果摘要。
5. 能否建立可由第三方重新計算的抽籤流程。
6. 能否把鏈上紀錄與鏈下 FastPass、Hybrid、LuckyDraw 流程可靠地連起來。

---

# 1. 先釐清官方網路設定（非常重要）

Meta Earth 文件同時有 ME Hub（Cosmos / HUB）與 EVM 合約操作的設定。**兩者的 Chain ID 和 RPC 不可以混為一談。**

## 1.1 ME Hub Testnet（SDK 的 HUB / Cosmos 操作）

官方開發文件目前列出的測試網資料：

| 項目 | 官方文件列出的值 |
|---|---|
| Hub Chain ID | `mechain_400-1` |
| 貨幣符號 | `MEC` |
| RPC | `https://beta-hub-26657.explorer-testnet.me` |
| REST API | `https://beta-hub-1317.explorer-testnet.me` |
| gRPC | `https://beta-da-9090.explorer-testnet.me:9090` |
| Explorer | `https://www.explorer-testnet.me/` |

## 1.2 EVM Testnet（Solidity / ethers.js 操作）

官方 `meta-earth-js-sdk` README 的 EVM Contract Operations 區段列出：

| 項目 | SDK README 列出的預設值 |
|---|---|
| EVM RPC | `http://118.175.0.249:8545` |
| EVM Chain ID | `400` |

注意：

- `mechain_400-1` 是 Hub 網路的 Chain ID 字串；`400` 是 SDK README 所列 EVM RPC 的 Chain ID。不要把兩者互換。
- 不可只照抄預設值；Agent 必須對實際 RPC 呼叫 `eth_chainId`、`eth_blockNumber`，並確認 Explorer 是否能查到交易。
- SDK README 提醒：瀏覽器中的 HTTPS 網站直接呼叫 HTTP EVM RPC 會遇到 Mixed Content 阻擋。PoC 可先在 Node.js 後端測試；前端若要直接呼叫，必須確認有可用 HTTPS RPC 或改由後端代理。
- SDK README 說明 EVM Testnet 有預設設定，但 Mainnet EVM 操作需明確提供 RPC 與 Chain ID；README 亦提醒其 EVM 寫入流程尚未以 Live Mainnet Deployment 驗證。因此本 PoC 一律先用 Testnet，不得宣稱已驗證 Mainnet。

## 1.3 測試代幣

官方文件提到可透過官方 Faucet、Discord 社群或聯絡開發團隊取得測試代幣；同一文件亦將 Faucet 標示為開發中。SDK README 的 FAQ 建議聯絡 Meta Earth 團隊索取 Testnet Tokens。

執行事項：

- [ ] 先確認官方 Faucet 是否已正式啟用。
- [ ] 若不能領取，透過官方開發者社群或 `devsupport@mec.me` 申請測試代幣。
- [ ] 記錄申請日期、測試地址、取得代幣數量及網路。
- [ ] 只用測試錢包及測試代幣，不放入真實資產。

---

# 2. 開發環境與 SDK 安裝驗證

## 2.1 建立獨立 PoC 專案

建議不要直接在 FairDrop 主專案內試驗。先建立獨立目錄：

```bash
mkdir fairdrop-me-poc
cd fairdrop-me-poc
npm init -y
npm install meta-earth-js-sdk
npm install --save-dev typescript tsx vitest
```

如專案使用 pnpm，請統一使用 pnpm，不要混用 npm / pnpm lockfile。

## 2.2 SDK 初始測試

依官方 README 初始化 SDK：

```ts
import { MetaEarthSDK } from 'meta-earth-js-sdk';

const sdk = new MetaEarthSDK({
  config: {
    network: 'testnet',
    debug: true,
  },
});

await sdk.initialize();

console.log('SDK version:', sdk.getVersion());
console.log('Network:', sdk.getCurrentNetwork());
console.log('Environment:', sdk.getEnvironment());
```

### 驗收項目

- [ ] `npm install` 成功。
- [ ] TypeScript 可以編譯。
- [ ] `sdk.initialize()` 成功。
- [ ] `sdk.getVersion()` 有合理版本資訊。
- [ ] `sdk.getCurrentNetwork()` 顯示 Testnet。
- [ ] 能輸出可供除錯的錯誤訊息，但不洩漏私鑰、助記詞或敏感資料。

### 必須保存的證據

- Node.js 版本、npm/pnpm 版本。
- SDK 安裝版本（`npm ls meta-earth-js-sdk`）。
- 初始化成功的終端截圖或 log。
- 初始化失敗時的完整錯誤（移除機密資訊）。

**通過標準：** SDK 可在乾淨的 Node.js PoC 專案中安裝、初始化及輸出版本與網路資訊。

---

# 3. ME Hub Testnet 連線驗證

## 3.1 讀取網路資訊

使用官方 SDK 的 HUB 查詢方法：

```ts
const nodeVersion = await sdk.wallet.getNodeVersion('hub');
const networkStatus = await sdk.wallet.getNetworkStatus('hub');

console.log({ nodeVersion, networkStatus });
```

亦可用官方文件提供的 Hub RPC / REST 設定獨立確認端點是否可連線。

### 驗收項目

- [ ] `getNodeVersion('hub')` 成功。
- [ ] `getNetworkStatus('hub')` 成功。
- [ ] 回傳資料能確認節點有回應。
- [ ] Explorer 網址可開啟；若 Explorer 不穩定，記錄為外部服務限制，不可因此偽造交易成功。
- [ ] 實際讀取的 Hub Chain ID 與官方文件相符，或記錄官方目前設定已變更。

**通過標準：** SDK 與 Hub Testnet 至少一組讀取操作成功，並保存實際回傳內容。

---

# 4. EVM Testnet 連線驗證

此階段專門驗證 Solidity 合約部署路徑，與上一節 Hub RPC 分開測試。

## 4.1 設定 EVM RPC

SDK README 列出的 EVM Testnet 預設值：

```text
RPC: http://118.175.0.249:8545
Chain ID: 400
```

初始化時也可以明確設定：

```ts
const sdk = new MetaEarthSDK({
  config: {
    network: 'testnet',
    evmRpcUrl: process.env.ME_EVM_RPC_URL,
    evmChainId: Number(process.env.ME_EVM_CHAIN_ID),
    debug: true,
  },
});

await sdk.initialize();
```

`.env.example`：

```dotenv
ME_NETWORK=testnet
ME_HUB_CHAIN_ID=mechain_400-1
ME_HUB_RPC=https://beta-hub-26657.explorer-testnet.me
ME_HUB_REST=https://beta-hub-1317.explorer-testnet.me
ME_TESTNET_EXPLORER=https://www.explorer-testnet.me/
ME_EVM_RPC_URL=http://118.175.0.249:8545
ME_EVM_CHAIN_ID=400
```

上述值是官方文件目前列出的測試設定，Agent 仍要執行 RPC 驗證；若官方端點變更，以最新官方文件與實測為準。

## 4.2 直接呼叫 JSON-RPC

至少測試：

- [ ] `eth_chainId`
- [ ] `eth_blockNumber`
- [ ] `eth_getBalance`
- [ ] `eth_call`（可在部署後測）

### 驗收項目

- [ ] RPC 有回應。
- [ ] `eth_chainId` 回傳值可轉成十進位 `400`，或記錄實際變更。
- [ ] `eth_blockNumber` 有有效結果。
- [ ] RPC 中斷時，後端會回報錯誤而非顯示假成功。
- [ ] 確認 HTTP RPC 不由 HTTPS 瀏覽器直接呼叫。

**通過標準：** 能從 Node.js 確認 EVM RPC 的 Chain ID 與區塊高度。

---

# 5. ETH-derived ME Wallet 驗證

官方 SDK 的 EVM 合約部署與寫入方法要求使用透過 SDK 建立或匯入的 ETH-derived `me1` 帳戶，`addressType` 使用 `'eth'`。

## 5.1 建立專用測試錢包

```ts
const ethWallet = await sdk.wallet.createMnemonicWallet(
  undefined,
  0,
  'eth'
);

console.log('Test address:', ethWallet.address);
```

**安全要求：**

- 只能用專用測試錢包。
- 不可把助記詞或私鑰貼到聊天、Issue、截圖、Git commit 或 log。
- 不可將私人金鑰硬編碼到前端或原始碼。
- 若 SDK 建立的錢包物件包含 mnemonic / privateKey，輸出 log 前必須移除這些欄位。
- 目前只用於本地 PoC；正式產品應由使用者控制錢包簽署交易，不應讓平台保存使用者私鑰。

## 5.2 餘額與地址轉換

- [ ] 查詢該測試地址的 Hub 餘額。
- [ ] 確認地址屬於 ETH-derived 類型。
- [ ] 如需轉換 `me1` / `0x` 地址，使用 SDK 對應方法並驗證轉換結果。
- [ ] 確認該帳戶有足夠的測試 Gas。
- [ ] 如無測試代幣，向官方申請，不要自行假設 Faucet 可用。

**通過標準：** 建立一個專用測試 ETH-derived ME 帳戶，能查詢餘額並供後續 EVM 合約 PoC 使用。

---

# 6. ME ID 查詢與「一人一次」可行性驗證

這是 FairDrop 的最高風險整合項目之一，必須單獨做 PoC。

## 6.1 官方 SDK 已列出的 Identity API

```ts
// 以 ME 主帳戶地址查詢
const byAddress = await sdk.identity.getMeIdByAddress(mainAddress);

// 以 DID 查詢主帳戶與綁定子帳戶
const byDid = await sdk.identity.getMeIdByDid(did);

// 以 ETH-derived sub-account 查詢關聯 ME ID
const bySubAccount = await sdk.identity.getMeIdBySubAccount(subAccountAddress);
```

README 說明 `getMeIdByAddress` 可回傳 `hasMeId`，以及 `info.did`、`info.subAccount` 等資料；缺少紀錄時會回傳 `{ hasMeId: false, info: null }`。網路或非預期協定錯誤則會 throw。

## 6.2 必須執行的測試

- [ ] 使用一個已完成 ME ID 的測試地址呼叫 `getMeIdByAddress`。
- [ ] 記錄 `hasMeId`、`did`、`subAccount`（僅在允許的測試環境，不公開真人敏感資訊）。
- [ ] 使用未綁定 ME ID 的測試地址測試 `hasMeId: false`。
- [ ] 使用已綁定的 ETH-derived sub-account 呼叫 `getMeIdBySubAccount`。
- [ ] 用同一 ME ID 對應的主帳戶及子帳戶測試，確認它們是否回到同一 DID。
- [ ] 測試錯誤地址、RPC 逾時及服務錯誤，確保不會把錯誤誤判成無 ME ID。
- [ ] 取得官方對「ME ID 唯一性」及「第三方 DApp 能否依 DID 作一人一次限制」的書面確認。

## 6.3 FairDrop 建議設計

- 使用者連接錢包並簽署一次性登入 challenge。
- 後端透過官方 SDK 查詢其 ME ID。
- 後端將 DID 與 eventId 結合，建立活動專用的防重複參與鍵（例如使用伺服器秘密金鑰的 HMAC）。
- 資料庫對 `(event_id, participant_key)` 建立 UNIQUE constraint。
- 不把原始 DID、姓名、生日、證件資料或可識別的個資直接寫入公開鏈。

### 關鍵限制

SDK 的 ME ID 查詢 API 是已確認能力；**它不等於已確認存在「第三方網站登入授權流程」、也不等於已確認「Solidity 合約可直接查詢 ME ID / KYC 狀態」。**

如果要鏈上 enforce one-person-one-entry，先驗證官方是否提供合約可用的身份預編譯合約、查詢接口或正式 attestation。若沒有，PoC 可由後端身分驗證服務簽發活動專用 attestation，再由合約驗證授權簽章並記錄一次性 nullifier。報告必須揭露：此時鏈上信任的是授權 attester，ME ID 驗證發生在鏈下，而不是宣稱 Solidity 原生讀取 ME ID。

**通過標準：** 已證明同一 DID 的主帳戶與綁定子帳戶會被 FairDrop 識別為同一活動參與者；並清楚記錄身分驗證在鏈上或鏈下的信任邊界。

---

# 7. EVM Solidity 合約部署 PoC

官方 JS SDK README 已列出 EVM 合約部署、寫入、讀取及資訊查詢方法；EVM 功能標示為 Implemented，但文件要求 Mainnet 另設 RPC / Chain ID，且提醒 EVM 主網寫入尚未完成 live deployment 驗證。

## 7.1 先部署最小合約

先不要寫完整售票合約。建立一個最小 `FairDropProofRegistry.sol`，只驗證：

- `registerEvent(eventId, configHash)`：記錄活動設定摘要。
- `commitLottery(eventId, seedCommitment)`：記錄抽籤種子承諾。
- `setParticipantRoot(eventId, merkleRoot)`：記錄報名名單 Merkle Root。
- `publishResultRoot(eventId, resultRoot)`：記錄結果摘要。
- `getEventProofData(eventId)`：讀取上述摘要。

基本要求：

- eventId 不可重複建立或必須定義更新規則。
- 抽籤承諾及名單 Root 鎖定後不可任意覆寫。
- 只有活動建立者或授權角色可寫入。
- 所有重要操作發出 Solidity Events。
- 不記錄姓名、DID 原文、Email、手機或 QR Token。
- 為所有狀態轉換寫單元測試。

## 7.2 使用官方 SDK 部署

README 的方法形式：

```ts
const deployment = await sdk.contract.deployEvmContract({
  sender: ethWallet.address,
  abi,
  bytecode,
  constructorArgs: [],
});

console.log({
  contractAddress: deployment.contractAddress,
  transactionHash: deployment.transactionHash,
});
```

部署後執行：

```ts
const info = await sdk.contract.getEvmContractInfo(
  deployment.contractAddress
);

console.log({
  address: info.address,
  chainId: String(info.chainId),
  isContract: info.isContract,
  transactionCount: info.transactionCount,
});
```

## 7.3 寫入與讀取

```ts
const writeResult = await sdk.contract.executeEvmContract({
  sender: ethWallet.address,
  contractAddress,
  abi,
  method: 'registerEvent',
  args: [eventId, configHash],
  value: '0',
});

const readResult = await sdk.contract.queryEvmContract({
  contractAddress,
  abi,
  method: 'getEventProofData',
  args: [eventId],
});
```

Agent 必須依實際 ABI / Solidity 函式簽章調整範例。

### 驗收項目

- [ ] Solidity 編譯成功。
- [ ] SDK 成功部署 EVM 合約。
- [ ] 回傳真實 contract address 及 transaction hash。
- [ ] `getEvmContractInfo` 顯示 `isContract: true`。
- [ ] 成功寫入一筆活動設定 Hash。
- [ ] 成功讀取同一筆 Hash。
- [ ] Explorer 能查到部署及寫入交易（若 Explorer 尚未完整支援，另以 RPC 驗證並記錄）。
- [ ] 錯誤交易不會被前端顯示為成功。

**通過標準：** 一份 Solidity 合約在 Meta Earth EVM Testnet 有部署交易，並成功寫入、讀取資料。

---

# 8. WASM 與 EVM 技術選擇

官方文件列出 EVM / WASM 雙虛擬機；ME Hub 開發指南亦說明 WASM 合約可用 Rust，並提供 Store Code、Deploy / Instantiate、Execute、Query 的開發路徑。官方 JS SDK README 同時列出 WASM 與 EVM 合約 API。

對 FairDrop MVP 的建議：

- 優先選 EVM + Solidity，因為售票、權限與 ERC-721 生態工具較容易沿用。
- 暫時不要同時開發 EVM 與 WASM 兩套合約。
- 若 EVM Testnet PoC 失敗，再評估 WASM，而不是一開始雙軌開發。

### 驗收項目

- [ ] EVM 合約部署測試先完成。
- [ ] 若改用 WASM，必須提交改用原因、Rust 工具鏈版本、Store Code Tx、Code ID、Instantiate Tx 及 Query 結果。

---

# 9. 公平抽籤演算法 PoC（不依賴官方 VRF）

目前在已查閱的 Meta Earth 官方開發文件及 JS SDK README 中，尚未找到可直接使用的官方 VRF / Randomness Oracle API。這不代表網路一定沒有相關服務，但本專案在取得官方證明前，不得假設它存在。

## 9.1 MVP 抽籤流程

- [ ] 活動建立時固定抽籤演算法版本。
- [ ] 主辦方在報名期間前公布 `seedCommitment = SHA256(secretSeed)`。
- [ ] 報名截止後鎖定參與者清單。
- [ ] 以 canonical serialization 和固定排序計算 Participant List Hash / Merkle Root。
- [ ] 將 Seed Commitment 與 Participant Root 寫入 Testnet。
- [ ] 依規則取得隨機來源。
- [ ] 公開 Seed 及隨機來源證據。
- [ ] 使用固定版本演算法產生 Winners / Waitlist。
- [ ] 將 Result Root 寫入 Testnet。
- [ ] 提供第三方獨立驗證程式。

## 9.2 隨機來源優先順序

1. 若官方提供且文件完整的 VRF / Oracle，優先驗證。
2. 否則 PoC 評估外部公開 Randomness Beacon（例如 drand），固定未來輪次並驗證其簽章／證明。
3. 也可研究多方 Commit-Reveal，但必須處理最後揭露者 withholding / abort 的風險。
4. 不可只使用 `Math.random()`、伺服器時間戳或主辦方單方面可任意挑選的 Seed。
5. 不可單憑 `block.timestamp` 或一般區塊雜湊就宣稱具有強 VRF 安全性。

## 9.3 抽籤實作測試

- [ ] 同一輸入重跑 100 次，結果完全一致。
- [ ] 修改 Seed，驗證結果改變且 Commitment 驗證失敗。
- [ ] 修改參與者清單，驗證 Merkle Root 不同。
- [ ] 重複參與者被拒絕。
- [ ] 中籤數量不超過可分配名額。
- [ ] 不會重複中籤。
- [ ] 候補排序可重現。
- [ ] 非法或缺漏 Reveal 會進入事先定義的 fallback / cancel 狀態。
- [ ] 不可事後修改演算法版本或參與名單。
- [ ] 第三方 CLI 能下載公開資料並重算結果。

**通過標準：** 抽籤結果由公開資料決定，第三方可獨立重算並得到相同中籤及候補名單；同時文件清楚說明隨機來源的信任假設及失敗處理。

---

# 10. ME ID 與 Solidity 合約的整合邊界

此階段是官方技術需要特別回覆的問題。

官方 ME Hub 文件描述 DID 身分系統，以及合約可用地址與 ME ID 映射管理權限的設計方向；但目前公開資料尚未給出可直接複製使用的 Solidity `getMeId()` / KYC 驗證介面或預編譯合約 ABI。

Agent 必須驗證下列其中一條路徑：

### 路徑 A：合約原生驗證（優先詢問官方）

- [ ] 官方提供可供 EVM Solidity 合約呼叫的 ME ID / DID 查詢介面。
- [ ] 官方提供介面 ABI、地址、部署網路及授權方式。
- [ ] 合約可讀取驗證狀態或唯一識別資訊。
- [ ] 在測試網完成正反例測試。

只有上述實測成功，才能宣稱「合約直接驗證 ME ID」。

### 路徑 B：後端驗證 + 授權 Attester（可作 MVP 備案）

- [ ] 後端使用 SDK `getMeIdByAddress` 驗證帳戶。
- [ ] 後端建立每場活動專用的 participant nullifier。
- [ ] 後端簽發包含 eventId、nullifier、票券上限、有效期限及 nonce 的 attestation。
- [ ] 合約只接受授權 attester 的簽章。
- [ ] 合約檢查 nullifier 是否已使用，避免重複領取。
- [ ] 記錄 attester 權限管理方式與撤銷流程。

此架構表示：ME ID 查詢在鏈下進行，鏈上驗證的是授權 attester 簽發的證明。必須在 Demo、文件及簡報中如實揭露信任邊界。

---

# 11. FastPass 排隊與購票併發測試

FastPass 不應把「使用者按下按鈕的本機時間」當成可靠的先後證據。MVP 以後端收到且通過資格檢查的請求序號作為排序依據。

## 測試情境

設定 10 張票，同時送入至少 100 筆有效購票請求。

- [ ] 使用資料庫交易、鎖或 Redis 原子操作確保不超賣。
- [ ] 每個活動產生單調遞增的 server-side queue sequence。
- [ ] 排隊 Token 由伺服器簽章，含 eventId、participantKey、sequence、expiry。
- [ ] 前端不能自行修改序號。
- [ ] 同一 participantKey 不能建立多個有效排隊資格。
- [ ] 只有前 10 個符合規則的申請可取得預留購票權。
- [ ] 付款逾時時，預留名額安全釋出給候補者。
- [ ] 併發測試不得超賣或重複發票。

### 公平性聲明

系統能證明的是「請求依照 FairDrop 服務端記錄的有效接收順序處理」，而不是無法客觀測量的「誰在全球網路上最早點擊滑鼠」。對外說明時不可誇大。

---

# 12. Hybrid 混合模式測試

假設總票數 100：FastPass 70、LuckyDraw 30。

- [ ] 兩個票池總和等於 100。
- [ ] FastPass 不可超過 70。
- [ ] Lottery 不可超過 30。
- [ ] FastPass 已成功取得票的人，依活動規則排除於 Lottery 池。
- [ ] FastPass 付款逾時釋出票券時，依事先公告規則回到原票池或指定候補池。
- [ ] 同一人不可跨池超過 maxPerUser。
- [ ] 活動總發票數永遠不超過 100。
- [ ] 所有票池調整都有可追蹤紀錄。

---

# 13. 模擬付款、票券與 QR 驗票測試

這些屬於 FairDrop 自行開發功能，不是 ME 官方提供的售票服務。

## 13.1 Mock Payment

- [ ] 建立唯一 Order ID。
- [ ] 後端驗證訂單金額與票種。
- [ ] 模擬成功、失敗、逾時及取消。
- [ ] 同一訂單不可重複付款。
- [ ] 前端不可自行把訂單改成 SUCCESS。
- [ ] 付款成功才發行票券。
- [ ] 所有 UI 明確標示「Demo 模擬付款，不會產生真實金流」。

## 13.2 Ticket / QR

- [ ] 付款成功後簽發唯一 Ticket ID。
- [ ] QR 內容使用不可預測 Token，不包含個資。
- [ ] 後端驗證 QR Token 的簽章及狀態。
- [ ] 核銷採原子操作，防止同一張票重複核銷。
- [ ] 已轉讓票券的舊 Token 失效。
- [ ] 已撤銷或已使用票券不可再次入場。
- [ ] 建立掃描失敗、網路中斷與人工核對流程。

---

# 14. 官方轉讓與 NFT 票券技術驗證

官方 ME Hub 文件列出 ERC-721 / MRC-721 標準方向，並描述 NFT 作為唯一識別數位資產的應用；但這不代表官方已經提供 FairDrop 現成票券合約。

MVP 先做鏈下 Ticket + QR；完成核心流程後再做 NFT / 官方轉讓 PoC。

- [ ] 確認 SDK / EVM Testnet 可部署 ERC-721 合約。
- [ ] 以測試合約發行一張測試票券。
- [ ] 測試 ownerOf / transferFrom 或受控轉讓方法。
- [ ] 評估是否限制只能走官方轉讓流程。
- [ ] 轉讓成功後撤銷舊 QR Token。
- [ ] 測試票券已核銷、已撤銷、已過期時不得轉讓。
- [ ] 評估價格上限需如何與真實支付流程整合。

---

# 15. 官方文件目前未明確證實的事項

Agent 不得自行補成「已支援」。逐項向官方詢問並記錄回覆：

- [ ] 是否有官方 EVM VRF / Randomness Oracle？若有，文件、合約地址及使用範例為何？
- [ ] 是否有 Solidity 可呼叫的 ME ID / DID / KYC 查詢介面？若有，ABI、地址及權限要求為何？
- [ ] 是否有正式的第三方 DApp ME ID 授權／登入流程？
- [ ] `getMeIdByAddress` 的回傳欄位是否包含 ME ID 驗證級別、KYC 狀態、撤銷／失效狀態？
- [ ] 是否有推薦的 EVM Testnet HTTPS RPC？SDK README 的預設 EVM RPC 是 HTTP。
- [ ] Testnet EVM Chain ID 是否仍為 400？EVM RPC 是否仍可用？
- [ ] Testnet MEC 如何申請？Faucet 是否已正式上線？
- [ ] MRC-721 是否有官方合約範本或已部署的標準合約可供測試？
- [ ] 主網 EVM 寫入目前是否已正式驗證？可否提供官方部署指引？

聯絡方式：`devsupport@mec.me`

建議附上：專案名稱 FairDrop、Hackathon 開發用途、預計使用的 SDK API、遇到的限制及希望官方提供的文件或測試帳戶。

---

# 16. `.env.example` 建議欄位

```dotenv
# General
NODE_ENV=development
ME_NETWORK=testnet

# ME Hub / Cosmos layer
ME_HUB_CHAIN_ID=mechain_400-1
ME_HUB_RPC=https://beta-hub-26657.explorer-testnet.me
ME_HUB_REST=https://beta-hub-1317.explorer-testnet.me
ME_HUB_GRPC=https://beta-da-9090.explorer-testnet.me:9090
ME_TESTNET_EXPLORER=https://www.explorer-testnet.me/

# EVM layer: keep this separate from Hub chain ID
ME_EVM_RPC_URL=http://118.175.0.249:8545
ME_EVM_CHAIN_ID=400

# Test-only deployer; never commit an actual key
ME_TEST_DEPLOYER_PRIVATE_KEY=

# App database / queue
DATABASE_URL=
REDIS_URL=

# App signing secret for per-event pseudonymous participant keys
PARTICIPANT_HMAC_SECRET=

# Authorized attester key, if using backend-attestation architecture
ATTESTER_PRIVATE_KEY=
```

`ME_TEST_DEPLOYER_PRIVATE_KEY` 與 `ATTESTER_PRIVATE_KEY` 只能存在本機受保護的環境變數或 Secret Manager，不可提交 Git。前端不得取得部署者或 Attester 私鑰。

---

# 17. 完成證據與交付格式

每一個驗證項目，Agent 都必須輸出：

1. 狀態：PASS / FAIL / BLOCKED / NOT TESTED。
2. 測試日期與時間（UTC）。
3. 執行環境及 SDK 版本。
4. 實際執行命令或程式碼位置。
5. 脫敏後的終端輸出。
6. 交易 Hash / 合約地址 / Explorer URL（如適用）。
7. 預期結果與實際結果。
8. 失敗原因及下一步。

不得只用「已完成」、「應該可以」或靜態 UI 截圖當作驗收證據。

## 必須交付檔案

- `docs/ME_TECH_VERIFICATION_REPORT.md`
- `docs/ME_OFFICIAL_QUESTIONS.md`
- `poc/me-sdk-smoke-test/`
- `poc/identity-query/`
- `contracts/FairDropProofRegistry.sol`
- `contracts/test/`
- `scripts/deploy-testnet.ts`
- `.env.example`
- `README.md`

---

# 18. Go / No-Go 閘門

## Gate A：SDK 與網路

**GO 條件：** SDK 初始化、Hub 讀取及 EVM RPC 讀取至少都成功。  
**NO-GO 處理：** 先查端點、網路設定、測試代幣及官方服務狀態，不開始完整 DApp 開發。

## Gate B：ME ID

**GO 條件：** 能查詢有 ME ID 的地址、辨識無 ME ID 地址，並確認主帳戶與綁定子帳戶映射；已明確選定鏈上或鏈下驗證信任模型。  
**NO-GO 處理：** 暫以一般錢包簽章登入作 Demo，ME ID 模組隔離，不宣稱一人一真人已實現。

## Gate C：EVM 合約

**GO 條件：** Testnet 部署、寫入、讀取及 Explorer / RPC 驗證成功。  
**NO-GO 處理：** 若 EVM 測試路徑不可用，評估官方 WASM 合約路徑；不要同時無限制擴張兩套實作。

## Gate D：公平抽籤

**GO 條件：** 固定參與名單、隨機來源、演算法版本及可重算結果；測試 Seed 未揭露及資料異動情況。  
**NO-GO 處理：** 不對外宣稱「完全不可操控」；先採用有清楚信任假設的 PoC 或取消流程。

## Gate E：完整 FairDrop MVP

**GO 條件：** FastPass、LuckyDraw、Hybrid 都通過併發、重複資格、付款逾時及不超賣測試；至少一項關鍵活動紀錄在 ME Network 有真實 Testnet 交易。

---

# 19. 可直接交給 Coding Agent 的執行指令

請先只執行本技術驗證清單，不要立即開發完整 FairDrop 售票網站。

1. 建立獨立 PoC 專案。
2. 安裝並測試官方 `meta-earth-js-sdk`。
3. 分別測試 ME Hub Testnet 與 EVM Testnet；不可混用兩者的 Chain ID / RPC。
4. 測試官方 `sdk.identity.getMeIdByAddress`、`getMeIdByDid`、`getMeIdBySubAccount`。
5. 用專用測試錢包建立 ETH-derived ME 帳戶。
6. 部署最小 Solidity `FairDropProofRegistry` 合約。
7. 完成一筆真實 EVM Testnet 部署交易及一筆寫入交易。
8. 建立 Commit-Reveal + Merkle Root 抽籤 PoC，並提供可由第三方獨立重算的驗證腳本。
9. 驗證 FastPass 後端併發排序與不超賣設計，不必先接真實金流。
10. 對所有無法確認的官方功能標示 BLOCKED，整理問題寄給 `devsupport@mec.me`。

完成後先產出 `docs/ME_TECH_VERIFICATION_REPORT.md`，其中每項均須有 PASS / FAIL / BLOCKED / NOT TESTED、證據、實測結果及風險。**在 Gate A、B、C 的結果清楚之前，不要開始大規模開發完整平台。**

---

# 20. 官方參考資料

以下均為本清單編寫時查閱的 Meta Earth 官方網站或官方 GitHub 資料。實際開發時仍需檢查是否有新版文件：

1. Meta Earth Developer Center：<https://www.mec.me/en-US/developer-center>
2. Meta Earth 官方文件 - ME Hub Development Guide：<https://github.com/openmetaearth/me-docs/blob/main/docs/development-guides/for-developers.md>
3. Meta Earth 官方文件 - ME Account Details：<https://github.com/openmetaearth/me-docs/blob/main/docs/getting-started-for-developers/account-details.md>
4. Meta Earth 官方 JS SDK：<https://github.com/openmetaearth/meta-earth-js-sdk>
5. ME ID 官方介紹：<https://www.mec.me/en-US/me-id>
6. ME Pass 官方介紹：<https://www.mec.me/en-US/me-pass>
7. Testnet Explorer：<https://www.explorer-testnet.me/>
8. 官方開發支援：<mailto:devsupport@mec.me>

