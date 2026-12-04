# FairDrop｜致 Meta Earth 官方技術支援詢問單與測試代幣申請草稿

> **狀態說明**：依專案指示，**本檔案僅預先備妥，尚未對外寄出任何信件或訊息**。待團隊確認收款測試地址與聯絡人資訊後，可直接複製下方英文信件寄至官方支援信箱 `devsupport@mec.me`。

---

## 一、收件資訊與寄送前檢核

- **收件信箱**：`devsupport@mec.me`
- **建議主旨**：`[Hackathon Technical Inquiry & Testnet MEC Request] FairDrop — ME ID, EVM Precompiles & JS SDK Verification`
- **寄出前請填入**：
  1. `[YOUR_TEAM_NAME / CONTACT_NAME]`：團隊名稱與聯絡人
  2. `[YOUR_DEDICATED_TEST_ME1_ETH_ADDRESS]`：團隊自行安全保管助記詞之專用測試 ETH-derived `me1...` 地址（以及對應之 `0x...` 地址；切勿附上私鑰或助記詞）

---

## 二、可直接複製寄出的英文信件範本（Ready-to-Send Email Template）

```text
To: devsupport@mec.me
Subject: [Hackathon Technical Inquiry & Testnet MEC Request] FairDrop — ME ID, EVM Precompiles & JS SDK Verification

Hello Meta Earth Developer Support Team,

We are developing "FairDrop", an anti-scalping and verifiable fair ticketing DApp built on the Meta Earth ecosystem (ME ID + ME Network) for the hackathon. Before starting full-scale application development, we completed a technical PoC using your official repository `openmetaearth/meta-earth-js-sdk` (v1.0.0, commit a56f3e9) against ME Hub Testnet (`mechain_400-1`) and ME EVM Testnet (Chain ID `400`).

We would greatly appreciate your help with (A) a Testnet MEC token grant for EVM contract deployment verification, and (B) official clarification on several technical boundaries below:

------------------------------------------------------------
A. Testnet MEC Token Request (For PoC Smart Contract Deployment)
------------------------------------------------------------
- Project Name: FairDrop (Fair Event Ticketing with ME ID & Verifiable Lottery)
- Purpose: Deploying and testing `FairDropProofRegistry.sol` and ERC-721/MRC-721 ticket PoC contracts on Testnet
- Target Network: ME Hub Testnet (`mechain_400-1`) / ME EVM Testnet (Chain ID `400`)
- Dedicated Test ETH-derived ME Address (`me1...`): [YOUR_DEDICATED_TEST_ME1_ETH_ADDRESS]
- Converted EVM Address (`0x...`): [YOUR_DEDICATED_TEST_0X_ADDRESS]
- Requested Amount: Sufficient Testnet MEC for ~20 contract deployments and state-write test transactions
- Question: Is an automated public Testnet Faucet currently live, or is manual developer support/Discord distribution the official path?

------------------------------------------------------------
B. Technical Questions on Unconfirmed Capabilities
------------------------------------------------------------
1. Official EVM VRF / Randomness Oracle:
   - Does Meta Earth currently provide an official EVM VRF or Randomness Oracle on Testnet/Mainnet?
   - If yes, could you share the documentation, contract addresses, ABI, and usage examples? (Otherwise, FairDrop will use Commit-Reveal + verified external randomness beacon with on-chain Merkle commitments.)

2. Native Solidity ME ID / DID / KYC Precompile or Interface:
   - Is there an official EVM precompile or system contract that allows a Solidity smart contract to directly query an address's ME ID / DID / KYC status on-chain?
   - If yes, what are the contract/precompile address, ABI, target networks, and permission rules?
   - Also, can third-party DApps rely on ME ID `did` uniqueness (along with main-account <-> ETH sub-account mapping) to enforce one-person-one-entry rules? (If no Solidity precompile exists yet, we will transparently use off-chain `sdk.identity` verification + an authorized backend attester with on-chain one-time nullifiers.)

3. Official Third-Party DApp ME ID Login / OAuth / Wallet Auth Flow:
   - Is there an official ME Pass / browser wallet authorization or "Sign in with ME ID" SDK flow recommended for third-party web DApps, or should DApps use standard wallet message-signing challenges combined with backend `sdk.identity.getMeIdByAddress` / `getMeIdBySubAccount` lookups?

4. `getMeIdByAddress` / `DidDidInfo` Lifecycle & Revocation Semantics:
   - In our Testnet verification of `/metaearth/did/did_infos` and `sdk.identity.getMeIdByDid`, we observed `status` (`DID_STATUS_ACTIVE` / `DID_STATUS_INACTIVE`), `kycLevel` (`KYC_LEVEL_NONE`..`KYC_LEVEL_FIVE`), `regionId`, and `subAccount`.
   - Could you confirm how revoked, expired, or re-bound ME IDs are represented in `status` and `kycLevel`, and whether `DID_STATUS_ACTIVE` + `kycLevel >= KYC_LEVEL_ONE` (or `KYC_LEVEL_TWO`) is the recommended check for verified human eligibility?

5. Recommended HTTPS EVM Testnet RPC Endpoint:
   - `meta-earth-js-sdk` defaults to `http://118.175.0.249:8545` (Chain ID `400`). Calling an HTTP RPC directly from an HTTPS web frontend triggers browser Mixed Content blocking.
   - Is there an official HTTPS EVM Testnet RPC URL (similar to `https://beta-hub-26657.explorer-testnet.me` for Hub RPC), and is Chain ID `400` permanent for EVM Testnet?

6. MRC-721 Standard Contract Template:
   - Does Meta Earth provide an official MRC-721 Solidity template, interface extension, or deployed reference contract on EVM Testnet beyond standard OpenZeppelin ERC-721?

7. Mainnet EVM Deployment Readiness:
   - The `meta-earth-js-sdk` README notes that the EVM write workflow has not yet been validated through a live Mainnet deployment. What are the official Mainnet EVM RPC URL, Chain ID, and deployment guidelines when projects graduate from Testnet?

------------------------------------------------------------
C. Constructive SDK Feedback from Our PoC Testing
------------------------------------------------------------
During our clean-room PoC on Node.js v24 (Windows), we noted three items that may help your SDK team:
1. Public npm Registry: Running `npm install meta-earth-js-sdk` currently returns `npm error code ENOVERSIONS (No versions available for meta-earth-js-sdk)`. Building directly from `github.com/openmetaearth/meta-earth-js-sdk` works well (with `--legacy-peer-deps` due to `@types/node@^18.15.3` vs `vitest@^4.0.10`).
2. Hub Endpoint Config Alignment: `me-docs` lists `https://beta-hub-1317.explorer-testnet.me`, while `src/config/define.ts` in `meta-earth-js-sdk` defaults to `http://118.175.0.249:1317` (both currently serve `mechain_400-1` in sync, though HTTPS avoids browser Mixed Content).
3. `sdk.getEnvironment()` in Bundled Node ESM: Due to `vite-plugin-node-polyfills` shimming `process` in `dist/index.js`, `sdk.getEnvironment()` returns `'unknown'` instead of `'node'` under Node.js ESM.

Thank you very much for your time and support!

Best regards,
[YOUR_TEAM_NAME / CONTACT_NAME]
FairDrop Team
```

---

## 三、繁體中文問題對照清單（供團隊內部追蹤回覆狀態）

| 編號 | 對應檢核表項目 | 目前狀態 | 實測已知線索 | 待官方書面確認內容 |
|---|---|---|---|---|
| Q1 | Testnet MEC 取得與 Faucet 狀態（§1.3, §15） | `BLOCKED` | 新建測試錢包餘額為 `0`，無法廣播上鏈寫入交易 | Faucet 是否已正式上線？請撥付測試代幣至專用測試地址 |
| Q2 | 官方 EVM VRF / Randomness Oracle（§9, §15） | `NOT CONFIRMED` | 官方文件與 SDK 原始碼均未見 VRF 模組 | 是否有官方 VRF 合約地址、ABI 與範例？ |
| Q3 | Solidity 原生查詢 ME ID / KYC 介面（§6, §10, §15） | `NOT CONFIRMED` | 公開文件與 SDK 未提供 EVM Precompile ABI；目前 PoC 已備妥「後端驗證 + 授權 Attester + Nullifier」備案 | 是否存在 EVM 可呼叫之預編譯合約或系統合約？能否依 DID 作一人一次限制？ |
| Q4 | 第三方 DApp 正式 ME ID 授權／登入流程（§6.3, §15） | `NOT CONFIRMED` | SDK 僅提供鏈上查詢，無 OAuth / ME Pass Web 連接協議封裝 | 是否有官方推薦之 ME Pass 網頁授權流程？ |
| Q5 | `getMeIdByAddress` 回傳欄位與撤銷狀態語意（§6.2, §15） | `PARTIALLY VERIFIED` | 實測鏈上回傳含 `did`, `address`, `pubkey`, `status` (`DID_STATUS_ACTIVE`), `regionId`, `kycLevel` (`KYC_LEVEL_TWO`), `subAccount` | 撤銷、停用或重新綁定時 `status` 與 `kycLevel` 之完整狀態轉換定義為何？ |
| Q6 | EVM Testnet HTTPS RPC 與 Chain ID 穩定性（§4, §15） | `PARTIALLY VERIFIED` | `http://118.175.0.249:8545` 實測可用且 Chain ID 為 `400`，但屬 HTTP | 是否有官方 HTTPS EVM RPC 供瀏覽器端使用？ |
| Q7 | MRC-721 官方合約範本（§14, §15） | `NOT CONFIRMED` | 標準 ERC-721 可正常編譯執行，未見專屬 MRC-721 Solidity 介面套件 | 是否有官方 MRC-721 範本或標準介面要求？ |
| Q8 | 主網 EVM 寫入驗證狀態與部署指引（§7, §15） | `NOT CONFIRMED` | SDK README 註明主網 EVM 寫入尚未經 live deployment 驗證，且 `MAIN_NET_CONFIG` 未預設 `evmRpcUrl` | 主網 EVM RPC、Chain ID 與正式部署指引為何？ |
| Q9 | `meta-earth-js-sdk` npm 發布狀態（§2 實測新發現） | `VERIFIED ISSUE` | `npm install meta-earth-js-sdk` 回傳 `ENOVERSIONS` | 官方預計何時發布至公開 npm registry，或建議鎖定哪個 Git Tag？ |
