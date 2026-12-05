# FairDrop — 公平活動票券與抽籤平台
## 完整產品需求規格書（PRD / SRS）v2.1

> **文件版本：** 2.1  
> **專案名稱：** FairDrop  
> **產品定位：** 公平活動票券分配、可驗證抽籤與電子票券平台  
> **主要展示情境：** 演唱會、音樂祭、粉絲見面會及熱門活動  
> **核心技術：** Meta Earth（ME）ID、Meta Earth EVM、Solidity、Attester、Commit-Reveal、drand、Merkle Tree、QR Code  
> **付款方式：** MVP 採用模擬付款（Mock Payment），不處理真實金流
> **v2.1 更新：** 聚焦現有範圍；明確排隊序號不對使用者顯示（§7.5）、失聯／離開、主動取消、座位分區及名額釋出規則；AI 功能不納入本版  
> **文件用途：** HackMD 專案需求文件、產品開發依據、AI Coding Agent 開發規格

---

# 文件使用說明與技術狀態聲明

本文件沿用 FairDrop 原始產品需求規格書的 34 個章節架構，並依據《FairDrop × Meta Earth 技術驗證報告 v1.0》修訂技術架構、流程、驗收條件與開發順序。

## 狀態定義

| 標記 | 定義 |
|---|---|
| **VERIFIED-PASS** | 技術驗證報告記載已實際測試通過；不代表已完成正式產品整合或正式部署 |
| **VERIFIED-BLOCKED** | 已完成部分前置測試，但受測試代幣、權限、外部服務等條件阻擋，尚未完成完整驗證 |
| **IMPLEMENT** | 需求已明確定義，正式產品仍須實作與測試 |
| **CONFIRM-WITH-ME** | 必須向 Meta Earth 官方取得文件或書面確認後才能視為支援 |
| **FUTURE** | 非 MVP 必要功能，保留未來擴充 |

## 本版依據的技術驗證事實

以下狀態來自團隊於 2026-12-04 至 2026-12-05 執行的技術驗證報告，並非本文件作者重新執行測試：

- Meta Earth JS SDK 從官方 GitHub 原始碼建置及初始化成功；公開 npm 安裝 `meta-earth-js-sdk` 當時回傳 `ENOVERSIONS`，因此正式開發必須鎖定 Git commit，不可假設 npm 套件已發布。
- Hub Testnet 讀取成功，網路識別為 `mechain_400-1`。
- EVM Testnet JSON-RPC 讀取成功，Chain ID 為 `400`。Hub Network ID 與 EVM Chain ID 是不同欄位，不可混用。
- 測試報告觀察到 EVM RPC 為 HTTP endpoint；瀏覽器 HTTPS 網頁不可直接呼叫該 HTTP RPC，MVP 必須由後端代理。
- ME ID 的地址、DID、子帳戶查詢在測試網實測成功；三組主帳戶／ETH 子帳戶樣本可歸一到相同 DID 與活動專屬 participant key。
- 公開文件及 SDK 尚未證實 Solidity 可原生讀取 ME ID。MVP 採取「後端 SDK 查詢＋授權 Attester 簽章＋合約一次性 Nullifier」架構。
- Solidity 合約編譯、本地 EVM 狀態轉換測試、EVM Testnet Gas 預估與合約資訊查詢通過；但測試錢包餘額為 0 wei，尚未完成真實上鏈部署與寫入交易。
- Commit-Reveal、外部隨機信標整合設計、Canonical Merkle Root、第三方驗證 CLI 的本地測試通過；100 次亂序輸入重算一致，篡改 Seed／名單及未揭露 Seed 的取消流程測試通過。
- FastPass 120 筆併發請求競爭 10 張票、Hybrid 雙池分配、Mock Payment 防竄改、QR Code 原子核銷及轉讓後舊碼失效的自動化測試通過。這些是測試環境／引擎測試，不等於正式部署後的實際大流量壓力測試。
- `FairDropProofRegistry.sol` 與 `FairDropTicket721.sol` 已完成編譯及本地測試；尚未取得真實 Testnet 合約地址及交易 Hash。

> **重要：** 本文件不得將「本地測試 PASS」、「RPC 讀取 PASS」、「Gas 預估 PASS」寫成「已完成 ME Network 鏈上部署」。Gate C 必須等到取得真實部署交易 Hash、合約地址及鏈上讀取證據後才算完成。

---

# 目錄

1. 專案背景與產品定位  
2. 專案目標  
3. 核心問題與解決方案  
4. 使用者角色與權限  
5. 系統功能總覽  
6. 活動分配模式  
7. FastPass 先到先得模式  
8. Hybrid 混合分配模式  
9. LuckyDraw 公平抽籤模式  
10. ME ID 身分驗證與 Attester 架構  
11. 公平抽籤、Commit-Reveal 與公開驗證  
12. 排隊與防機器人機制  
13. 候補與名額釋出  
14. 模擬付款、訂單與退款  
15. 電子票券與 QR Code 核銷  
16. 官方票券轉讓  
17. Meta Earth / ME Network 整合規格  
18. 活動主辦方管理後台  
19. 使用者前台  
20. 平台管理員後台  
21. 非 MVP 範圍聲明  
22. 通知系統  
23. 資料庫設計  
24. 智能合約設計  
25. 系統技術架構與專案結構  
26. API 設計  
27. 安全性、隱私與信任邊界  
28. UI/UX 設計需求  
29. 系統非功能性需求  
30. Demo 展示情境  
31. 開發階段與優先順序  
32. 驗收標準  
33. 未來擴充方向  
34. AI Coding Agent 開發指示  
附錄 A：狀態機與核心資料格式  
附錄 B：技術驗證報告對照表  
附錄 C：官方待確認事項

---

# 1. 專案背景與產品定位

## 1.1 專案背景

熱門演唱會及大型活動經常出現以下問題：

- 票券數量有限，需求遠超過供給。
- 開賣時大量使用者同時進入網站，造成瞬間流量及排隊壓力。
- 黃牛透過大量帳號、自動化程式或其他方式提高搶票機會。
- 使用者難以知道先到先得的排序是否公平。
- 抽籤活動的參與名單、隨機來源及中籤結果不透明。
- 中籤者可能逾期不付款，造成名額浪費。
- 票券可能遭高價轉售、偽造、截圖轉傳或重複核銷。
- 主辦方與參與者缺乏一套簡單、可公開驗證的分配紀錄。

FairDrop 希望利用 ME ID、後端公平分配服務、可驗證隨機流程及 ME Network 鏈上紀錄，改善活動票券分配的公平性、透明度與可驗證性。

## 1.2 產品定位

FairDrop 是一套結合身分資格驗證、票券分配、可驗證抽籤及電子票券管理的活動平台。

平台提供三種分配模式：

1. **FastPass：** 先到先得。
2. **Hybrid：** 先到先得＋公平抽籤。
3. **LuckyDraw：** 純公平抽籤。

使用者可透過 ME ID 取得活動參與資格。重要的資格證明、抽籤承諾、名單摘要及結果摘要可透過 ME Network 留下可查驗紀錄。後端負責即時排隊、訂單、候補、付款狀態及入場核銷。

## 1.3 核心 Slogan

**FairDrop — Fair Chances. Verifiable Results.**  
公平參與，結果可驗證。

## 1.4 核心價值

| 核心價值 | 說明 |
|---|---|
| Fairness | 依事先公告且可檢查的規則分配票券 |
| Transparency | 公開重要分配規則與抽籤資料 |
| Verifiability | 參與者及第三方可獨立重算抽籤結果 |
| Identity | 透過 ME ID 降低同一身分重複參與 |
| Anti-scalping | 降低大量帳號、囤票及非官方轉售的收益 |
| Traceability | 透過鏈上紀錄追蹤關鍵活動狀態 |
| Usability | 使用者不必理解區塊鏈也能完成報名、購票及驗票 |

## 1.5 MVP 範圍

MVP 以演唱會為主要展示情境，付款採模擬付款，不串接信用卡或真實金流。第一版必須完整展示三種分配模式、ME ID 驗證路徑、可重現抽籤、票券發行及 QR Code 核銷。另提供簡化的場館座位分區圖、選區／選位（依實作範圍）、限時保留及離開／失聯／未付款後的名額釋出與候補遞補流程。場館圖為 Demo 模擬配置，不要求完整複刻真實場館所有座位。

---

# 2. 專案目標

## 2.1 主要目標

1. 建立支援三種分配模式的活動票券平台。
2. 透過 ME ID 及活動專屬識別碼降低重複參與。
3. 以後端交易／佇列機制確保 FastPass 不超賣，並能稽核有效請求順序。
4. 以 Commit-Reveal、外部隨機信標及 Merkle Tree 建立可驗證抽籤流程。
5. 提供公開驗證頁面及第三方 CLI，讓使用者可重新計算抽籤結果。
6. 建立付款逾時、候補遞補及票券核銷流程。
7. 透過 Attester 與 Solidity 合約保存資格消耗及重要結果摘要。
8. 在 ME Network EVM Testnet 完成真實部署及至少一筆真實合約寫入交易。

## 2.2 MVP 必須完成

- 使用者登入及錢包連接。
- ME ID 查詢與活動資格檢查。
- 活動瀏覽及活動詳細頁。
- 主辦方建立活動。
- FastPass、LuckyDraw、Hybrid 三種模式。
- Commit-Reveal、drand 隨機來源驗證、Merkle Root。
- 公開抽籤驗證頁面與 CLI。
- Mock Payment。
- 候補及逾時、主動取消、排隊離開／失聯後的遞補。
- 簡化場館座位分區圖、票區庫存、限時保留及防止重複分配。
- 電子票券與 QR Code 核銷。
- Attester 簽章及一次性 Nullifier。
- ME Network EVM Testnet 真實部署與鏈上寫入證據。

## 2.3 MVP 不包含

- 真實信用卡或第三方金流。
- 正式商業售票所需的完整法遵／財務流程。
- 保證可承受任何規模的正式大流量。
- 已通過第三方安全審計的承諾。
- 官方尚未提供或未經確認的 ME ID Solidity 預編譯接口。
- AI 活動助手、AI 異常分析、AI 客服及 AI 數據分析。
- 完整複刻小巨蛋／大巨蛋的全部實際座位、視線與場館工程資料。

---

# 3. 核心問題與解決方案

| 使用者痛點 | FairDrop 解決方案 |
|---|---|
| 同一人建立多帳號重複參與 | ME ID 查詢、主／子帳戶歸一化及活動專屬 Nullifier |
| 搶票排序不透明 | 後端公平佇列、HMAC 簽章 Token、遞增序號及批次稽核摘要 |
| 抽籤可能被內定 | Seed Commitment、鎖定參與者 Merkle Root、外部隨機信標及公開重算 |
| 主辦方可能不揭露 Seed | 逾時取消流程與事前公告的失敗處理規則 |
| 中籤者不付款 | 付款期限、訂單逾時、候補遞補 |
| 票券遭複製 | 隨機 QR Token、HMAC、Token Version 及原子核銷 |
| 票券遭黃牛轉售 | 官方轉讓、價格上限選項、舊 Token 失效 |
| 鏈上資料難以理解 | 以活動頁顯示交易狀態、驗證摘要及人類可讀說明 |

---

# 4. 使用者角色與權限

## 4.1 Participant — 一般使用者

可以：

- 連接錢包及登入。
- 查詢 ME ID 驗證狀態。
- 瀏覽、搜尋及收藏活動。
- 參加 FastPass、LuckyDraw 或 Hybrid 活動。
- 查詢排隊、報名、抽籤、候補及訂單狀態。
- 使用 Mock Payment 完成模擬付款。
- 查看電子票券及 QR Code。
- 申請或接受官方票券轉讓。
- 下載自己參與活動的證明資料。
- 使用公開驗證工具檢查抽籤結果。

## 4.2 Organizer — 活動主辦方

可以：

- 申請及管理主辦方帳戶。
- 建立、編輯、發布及取消活動（依活動狀態限制）。
- 設定票種、數量、價格、分配模式及各階段時間。
- 設定每人購買上限、付款期限及候補規則。
- 提交 Seed Commitment、活動參與名單鎖定請求及抽籤設定。
- 查看報名、分配、付款、候補及核銷統計。
- 查看鏈上交易及公開驗證資訊。
- 發布活動公告。

限制：抽籤承諾、名單鎖定及結果發布後，不得透過一般管理介面任意修改。任何例外處理都必須記錄操作人、原因、時間及前後狀態。

## 4.3 Admin — 平台管理員

可以：

- 管理使用者及主辦方。
- 審核或停用活動。
- 處理檢舉及爭議。
- 查看系統操作紀錄。
- 查看交易佇列及鏈上同步狀態。
- 管理 Attester 授權名單及密鑰輪替流程（需更高權限）。

管理員不得任意修改已完成的抽籤結果或覆寫鏈上紀錄。

## 4.4 Attester — 身分資格簽發者

Attester 是 FairDrop MVP 中負責將鏈下 ME ID 驗證結果轉換為鏈上可驗證授權的受信任服務角色。

責任：

- 使用官方 SDK 查詢地址及 DID 的 ME ID 狀態。
- 將同一 ME ID 的主帳戶與已綁定子帳戶歸一化。
- 依活動規則建立活動專屬 participant key / nullifier。
- 簽發短效、限定活動、限定合約及限定用途的 Attestation。
- 記錄簽發、撤銷及異常狀態。

Attester 是信任邊界，不得宣稱此架構是完全無信任。私鑰不得放在前端或一般環境變數檔案中長期明文保存；正式環境應使用 KMS、HSM 或受控離線簽署服務。MVP 至少須隔離權限、限制存取並避免將私鑰寫入 Log。

## 4.5 Verifier — 驗證者

可以是一般參與者、評審、第三方或入場工作人員。依授權查詢：

- 活動規則及分配模式。
- 抽籤 Seed Commitment、參與者 Merkle Root、隨機來源及結果 Root。
- 票券狀態及核銷結果。
- ME Network 交易及合約紀錄。

---

# 5. 系統功能總覽

| 編號 | 功能 | 優先級 | 技術狀態 |
|---|---|---|---|
| F-001 | 錢包連接與登入 | P0 | IMPLEMENT |
| F-002 | ME ID 查詢及驗證 | P0 | VERIFIED-PASS（鏈下 SDK 查詢） |
| F-003 | 活動瀏覽 | P0 | IMPLEMENT |
| F-004 | 活動詳細資訊 | P0 | IMPLEMENT |
| F-005 | 主辦方建立活動 | P0 | IMPLEMENT |
| F-006 | FastPass | P0 | VERIFIED-PASS（引擎測試） |
| F-007 | LuckyDraw | P0 | VERIFIED-PASS（本地演算法／CLI） |
| F-008 | Hybrid | P0 | VERIFIED-PASS（引擎測試） |
| F-009 | 公開抽籤驗證 | P0 | VERIFIED-PASS（CLI；前端頁面待整合） |
| F-010 | Mock Payment | P0 | VERIFIED-PASS（自動化測試） |
| F-011 | 電子票券 | P0 | IMPLEMENT（合約及流程本地測試） |
| F-012 | QR Code 核銷 | P0 | VERIFIED-PASS（引擎測試） |
| F-013 | 候補及遞補 | P0 | VERIFIED-PASS（引擎測試） |
| F-014 | 官方票券轉讓 | P1 | VERIFIED-PASS（本地合約／引擎測試；未部署） |
| F-015 | ME Network 真實上鏈存證 | P0 | VERIFIED-BLOCKED（缺 Testnet MEC） |
| F-016 | 主辦方後台 | P0 | IMPLEMENT |
| F-017 | 管理員後台 | P1 | IMPLEMENT |
| F-018 | 通知系統 | P1 | IMPLEMENT |
| F-019 | 場館座位分區與庫存保留 | P1 | SPECIFIED（本版新增需求） |
| F-020 | 排隊離開／失聯／主動取消處理 | P1 | SPECIFIED（本版新增需求） |
| F-021 | 活動數據分析 | P1 | IMPLEMENT |
| F-022 | 公開驗證 CLI／資料 Bundle | P0 | VERIFIED-PASS（CLI PoC） |

優先級：P0 必須完成；P1 核心流程完成後優先；P2 進階擴充。

---

# 6. 活動分配模式

主辦方建立活動時必須選擇一種主要模式。所有模式共用活動、使用者、訂單、付款、票券及稽核資料模型。

## 6.1 FastPass — 先到先得

適用：一般演唱會售票、音樂祭、講座及限量活動。

核心規則：

- 以後端接受並確認的有效排隊請求順序分配，不以使用者裝置時間或未確認的鏈上交易排序作為唯一依據。
- 每個活動參與者以正規化後的 ME ID 活動專屬識別碼去重。
- 每位使用者有購買數量上限。
- 取得保留資格後須在期限內完成 Mock Payment。
- 使用者主動取消購票資格或訂單時，立即依預先公告的候補規則釋出名額。
- 使用者關閉頁面、斷線或停止操作時，不立即視為放棄；排隊階段依心跳逾時及短暫寬限期判定失聯，保留資格可在有效期限內恢復。已保留票券者仍維持原付款期限，逾時未付款才釋出，避免短暫斷線造成誤取消。
- 逾期未付款釋出名額，依預先公告的候補規則遞補。

## 6.2 Hybrid — 混合分配

適用：超熱門演唱會、粉絲見面會及需求量遠超供給量的活動。

活動將票券分為：

1. FASTPASS_POOL：先到先得名額。
2. LOTTERY_POOL：公平抽籤名額。

範例：總票數 100 張，FastPass 70 張，Lottery 30 張。

### Hybrid 名額處理規則

- 主辦方在活動開始前公布初始比例、回流政策、抽籤報名方式及付款期限。
- FastPass 已成功付款並取得票券的使用者，依活動規則排除於同活動抽籤池，避免跨池重複獲票。
- FastPass 保留名額因未付款而逾時釋出時，可依活動事前公布政策回流至 Lottery Pool。
- 若活動設定「自動納入未成功購票者」，必須在使用者開始參與前清楚告知；若設定需再次同意，則必須取得使用者同意。
- 每張票只能從一個分配池完成一次有效分配。
- 所有池之分配數量及狀態變更均須留下稽核紀錄。

範例：FastPass 70 張中 68 張完成付款、2 張逾時釋出；原抽籤池 30 張加回流 2 張，最終抽籤池為 32 張，總量仍為 100 張。此為報告已測試的規則案例，不代表所有活動固定使用此比例。

## 6.3 LuckyDraw — 純公平抽籤

適用：熱門演唱會、粉絲見面會、限量周邊及高需求活動。

核心規則：

- 報名期間內完成有效申請者具有相同的抽籤機會。
- 報名早晚不影響中籤機率。
- 每個 ME ID 對同一活動只能有一份有效參與資格。
- 截止後鎖定參與者名單及演算法版本。
- 透過事先公布的 Commit-Reveal 與公開隨機來源執行抽籤。
- 同時產生正取名單及有序候補名單。
- 中籤者須於期限內完成 Mock Payment，逾時依候補順序遞補。

---

# 7. FastPass 先到先得模式

## 7.1 時間管理

主辦方設定開賣時間、結束時間、時區、每人購買上限、付款期限、候補規則。後端使用 UTC 儲存時間，前端依使用者時區顯示。

## 7.2 公平排隊流程

1. 使用者登入並連接錢包。
2. 後端查驗 ME ID 資格，產生活動專屬 participant key。
3. 使用者提交排隊請求。
4. 後端在資料庫交易或具原子性佇列操作中分配單調遞增 sequence。
5. 後端簽發具有效期限的 HMAC 排隊 Token。
6. 使用者依序取得購票保留資格。
7. 後端建立訂單及保留庫存。
8. 使用者在期限內完成 Mock Payment。
9. 付款完成後發行票券；逾期則釋出並遞補。

## 7.3 公平性定義

FairDrop 的 FastPass 公平排序定義為「後端在活動開始後接受並確認的有效請求順序」，不是使用者實際點擊的絕對時間，也不保證網路延遲完全公平。

必須：

- 公布排序依據及開賣規則。
- 後端產生序號，前端不得自行指定或修改。
- 排隊 Token 綁定活動、參與者、序號、到期時間及簽章。
- 使用資料庫交易／原子操作避免超賣。
- 支援重複請求 Idempotency Key。
- 保存排隊結果及異常紀錄。
- 重要排序批次可建立 Hash 或 Merkle Root 錨定至 ME Network，供事後稽核。

不得宣稱鏈上交易排序等同使用者點擊順序。

## 7.4 排隊狀態

| 狀態 | 說明 |
|---|---|
| WAITING | 等待排隊 |
| PROCESSING | 正在分配 |
| PURCHASE_AVAILABLE | 可以購票 |
| RESERVED | 已保留票券，待付款 |
| SOLD_OUT | 票券售完 |
| WAITLISTED | 已加入候補 |
| EXPIRED | 排隊／保留資格逾期 |
| CANCELLED | 使用者主動取消 |
| ABANDONED | 排隊階段心跳逾時且超過寬限期，視為離開排隊 |

## 7.5 排隊畫面

- 前端不向一般使用者顯示任何排隊序號（包含自己的序號、全體 Queue Sequence 或「前面還有幾人」）；改顯示「排隊中」、「正在安排購票資格」、「可購票」、「已售完」等狀態。
- 可顯示個人排隊資格是否有效、連線狀態及必要的操作提示。只有在能可靠計算時才顯示預估等待時間，不得顯示虛假的精確等待秒數或進度百分比。
- 後端仍須保留 Queue Sequence、接受時間、Token、狀態變更及失聯／恢復紀錄，供排序、候補與稽核使用；隱藏序號不代表取消排序依據。
- 使用者在 WAITING 階段離開頁面或短暫斷線時，前端停止心跳；後端在設定的心跳逾時及寬限期後，才將該排隊資格標記為 ABANDONED／EXPIRED，並釋出其佔用的佇列處理名額。使用者於寬限期內重新連線，可使用原有效 Token 恢復狀態。
- 使用者已取得購票資格或訂單 RESERVED 後，離開頁面／斷線不等同主動取消，也不立即釋出庫存；訂單持續到原付款期限。使用者可按「取消本次購票」主動放棄，系統確認後立即取消並釋出名額。未主動取消且付款期限屆滿，才轉為 EXPIRED 並遞補。

---

# 8. Hybrid 混合分配模式

## 8.1 活動設定

主辦方可設定 FastPass 名額、Lottery 名額、每人上限、兩階段時間、付款期限、候補規則、FastPass 失敗者是否納入抽籤及未付款名額回流方式。

## 8.2 分配池不變量

任何時點都必須符合：

- `totalAllocated <= totalCapacity`
- `fastPassAllocated + lotteryAllocated <= totalCapacity`
- 同一活動 participant key 不得違反購買上限。
- 同一 Ticket ID 只能有一個有效持有人。
- 已成功付款並獲票者不得在同一活動重複獲得第二份資格，除非活動明確允許且仍在數量上限內。

## 8.3 名額回流

FastPass 保留票逾時或取消後，依活動建立時公告的規則：

- 回流原 FastPass 候補池；或
- 回流至 LuckyDraw Pool；或
- 進入主辦方公告的其他釋票流程。

MVP 預設支援回流至 Lottery Pool，並以報告中的 70 FastPass + 30 Lottery、2 張 FastPass 逾時回流成 32 張抽籤名額作驗收案例。

## 8.4 例外處理

- 抽籤開始後不得任意更改池別規則。
- 若抽籤名單已鎖定，新增名額必須依事前規則決定是否可納入；不得事後任意增加參與者或更換結果。
- 若回流發生在參與者清單鎖定前，應更新名單並重新建立對應 Root；若鎖定後才發生，應依活動事前公告的第二輪或候補流程處理，不得直接改寫已鎖定的抽籤資料。

---

# 9. LuckyDraw 公平抽籤模式

## 9.1 抽籤前資料

每場抽籤必須先確定並公布：

- Event ID。
- 抽籤名額及候補名額。
- 報名截止時間。
- Seed Commitment。
- Participant Merkle Root 的產生規則。
- 外部隨機信標種類及固定輪次／Round 規則。
- 演算法版本。
- Canonical Sorting 規則。
- 缺少 Reveal 或隨機信標異常時的處理規則。

## 9.2 參與者名單鎖定

報名截止後：

1. 排除不符合資格及重複參與者。
2. 以固定欄位及固定編碼格式建立參與者資料。
3. 以明確規格的 Canonical Sorting 排序。
4. 建立 Merkle Tree。
5. 產生 Participant Merkle Root。
6. 將 Root 與抽籤階段狀態寫入 ME Network（需真實交易確認）。
7. 提供參與者個人的 Merkle Proof。

公開資料不得包含真實姓名、完整 DID、身分證號或其他敏感個資。使用活動專屬匿名 participant commitment，避免跨活動關聯使用者。

## 9.3 Commit-Reveal

- 主辦方在承諾期限前產生秘密 Seed。
- 計算 Seed Commitment，並在報名或抽籤前上鏈／公開固定。
- 截止後公開 Seed。
- 驗證 `hash(revealedSeed) == seedCommitment`。
- Seed 的標準化編碼、Hash 演算法及 Domain Separation 必須寫入固定演算法版本。

## 9.4 外部隨機信標（drand）

MVP 使用事先指定的公開隨機信標作為額外熵來源，例如 drand。

要求：

- 在隨機值產生前就固定未來 Round，不可看到結果後再選 Round。
- 驗證 Beacon 的簽章／可驗證證明，不可只信任單一 HTTP API 回傳的字串。
- 記錄 Beacon 網路識別、Round、隨機值、簽章／驗證資料及取得時間。
- 外部 Beacon 無法取得或驗證失敗時，依事前公告的取消或備援規則處理，不可由主辦方臨時選擇另一個有利 Round。

ME Network 官方尚未被驗證提供原生 VRF／Randomness Oracle；drand 是外部服務整合，不得宣稱是 ME Network 原生功能。

## 9.5 最終隨機輸入與抽樣

最終隨機輸入必須綁定：

- 演算法版本。
- Event ID。
- Participant Merkle Root。
- Seed。
- 已驗證的 Beacon Randomness／Round。

使用固定、可重現且避免取樣偏差的演算法。若使用 Fisher-Yates，隨機索引需採無偏差取樣方式，不可直接用簡單 modulo 造成機率偏差。演算法版本一經活動開始不得更改。

## 9.6 結果與候補

- 產生正取者及依序排列的候補者。
- 中籤及候補不得重複。
- 人數不得超過公告名額。
- 結果 Root、抽籤狀態及必要摘要寫入 ME Network。
- 公開驗證 Bundle，不公開敏感個資。

## 9.7 Reveal 失敗處理

主辦方逾時未 Reveal 或 Reveal 不符合 Commitment 時，抽籤必須進入明確的取消狀態，例如 `CANCELLED_MISSING_REVEAL` 或 `CANCELLED_INVALID_REVEAL`。不得由管理員直接填入另一個中籤名單。退款及候補等後續依活動事前公告規則處理。

## 9.8 公開驗證工具

提供：

- 網頁版抽籤驗證頁面。
- 可下載的公開驗證 JSON Bundle。
- 第三方 CLI。

CLI 應能驗證 Seed Commitment、Participant Root、Beacon Round／Proof、演算法版本、中籤名單、候補名單及 Result Root。

---

# 10. ME ID 身分驗證與 Attester 架構

## 10.1 設計原則

目前技術驗證確認 `sdk.identity.getMeIdByAddress()`、`getMeIdByDid()`、`getMeIdBySubAccount()` 可對測試網進行查詢；但尚未確認 Solidity 可直接讀取 ME ID 的原生預編譯介面。因此 MVP 採「鏈下 SDK 驗證＋授權 Attester 簽章＋鏈上 Nullifier」路徑。

## 10.2 ME ID 查詢流程

1. 使用者連接 ETH-derived ME Wallet。
2. 前端要求使用者簽署登入 Nonce，後端驗證簽章並建立 Session。
3. 後端透過 Meta Earth JS SDK 查詢地址對應 ME ID。
4. 如果使用子帳戶登入，透過 `getMeIdBySubAccount()` 查詢。
5. 取得所屬 DID、狀態及必要欄位。
6. 確認主帳戶與綁定子帳戶是否歸屬相同 DID。
7. 檢查 DID 狀態符合活動資格政策。
8. 建立活動專屬 participant key / nullifier。

## 10.3 活動專屬 Participant Key

技術驗證報告所採概念：

`participantKey = deriveParticipantKey(hmacSecret, eventId, did)`

要求：

- 同一 ME ID 的主帳戶與已綁定子帳戶，在同一活動得到相同 participant key。
- 不同活動產生不同、不可直接互相比對的識別碼。
- 原始 DID 不得公開寫入鏈上。
- HMAC Secret 僅由後端安全管理，不能交給前端或寫入 Log。
- Secret 輪替須考慮既有活動重複參與防護，不能因輪替意外產生新的可重複資格。

## 10.4 Attestation 簽發

ME ID 查詢成功後，Attester 簽發活動專屬一次性資格證明。建議簽章資料至少綁定：

- `eventId`
- `participantNullifier`
- `walletAddress` 或指定的接收地址
- `chainId`
- `verifyingContract`
- `purpose` / `action`
- `issuedAt`
- `expiresAt`
- `nonce`
- `schemaVersion`

建議採用 EIP-712 typed structured data（實作前確認工具鏈與合約驗證一致）。

## 10.5 智能合約驗證

合約執行 `consumeAttestation` 時：

- 驗證簽章來自目前授權 Attester。
- 驗證活動存在且處於允許報名的狀態。
- 驗證 chainId、合約地址、活動 ID、purpose 及期限。
- 驗證 Nullifier 尚未使用。
- 標記 Nullifier 已消耗，避免重放。
- 發出可查詢 Event。

## 10.6 信任邊界與風險揭露

- 後端 SDK 查詢依賴 Meta Earth 提供的查詢端點及資料正確性。
- 鏈上合約信任授權 Attester 的簽章與密鑰管理。
- 這個 MVP 不是完全無信任系統，也不是「智能合約直接驗證真人」。
- ME ID 是否保證一個真人僅有一份身分，需以 Meta Earth 官方身分政策及認證程序為準。
- 若官方 API 暫時不可用，系統不得把 Demo 身分當成真實 ME ID。Demo 模式必須有清楚標示。

## 10.7 待官方確認

- 第三方 DApp 的正式登入／授權流程。
- ME ID 唯一性及 KYC 等級的正式定義與可用欄位。
- 合約是否有原生 ME ID 預編譯或可驗證介面。
- SDK 查詢結果的資料來源、更新延遲及服務可用性。

---

# 11. 公平抽籤、Commit-Reveal 與公開驗證

## 11.1 技術組合

MVP 使用：

**Commit-Reveal + 外部隨機信標（如 drand）+ Canonical Merkle Root + 第三方重算 CLI。**

ME Network 負責保存重要承諾與結果摘要，不宣稱提供原生 VRF。

## 11.2 抽籤流程

1. 主辦方產生 Seed 並提交 Seed Commitment。
2. 開放報名。
3. 截止後建立並鎖定 Participant Merkle Root。
4. 取得事前指定 Round 的外部隨機信標並驗證。
5. 主辦方 Reveal Seed。
6. 驗證 Commitment。
7. 依固定演算法產生正取及候補名單。
8. 建立 Result Merkle Root。
9. 將抽籤狀態及 Root 寫入 ME Network。
10. 發布可供第三方驗證的資料 Bundle。

## 11.3 取消狀態

- `CANCELLED_MISSING_REVEAL`：主辦方未在期限內公開 Seed。
- `CANCELLED_INVALID_REVEAL`：Reveal 與 Commitment 不相符。
- `CANCELLED_INVALID_BEACON`：外部隨機信標無法驗證且無合法備援。
- `CANCELLED_INVALID_PARTICIPANT_ROOT`：參與名單完整性驗證失敗。

## 11.4 公開驗證頁面

路由：`/verify/lottery/:eventId`

顯示：

- 活動名稱與抽籤模式。
- 有效報名數及名額。
- 演算法版本。
- Seed Commitment 與 Reveal 驗證狀態。
- Participant Merkle Root。
- 外部 Beacon 名稱、Round、驗證狀態。
- Result Merkle Root。
- ME Network 交易 Hash／合約地址（只有真實上鏈後才顯示為已確認）。
- 下載公開驗證 Bundle。
- 開啟第三方驗證說明。

## 11.5 公開資料隱私

不可公開姓名、電子郵件、電話、身分證字號或原始 DID。公開名單使用活動專屬的匿名參與者識別值及 Merkle Proof。

---

# 12. 排隊與防機器人機制

## 12.1 基本防護

- ME ID 資格檢查。
- 活動專屬參與者去重。
- 每人購買上限。
- API Rate Limit。
- CAPTCHA 或等效人機驗證（依活動風險啟用）。
- Idempotency Key。
- Nonce 及 Token 有效期限。
- 防止排隊 Token 重放。
- 防止前端偽造序號。

## 12.2 HMAC 排隊 Token

Token 綁定：

- Event ID。
- Participant Key／安全識別值。
- Queue Sequence。
- Issued At。
- Expires At。
- Token Version。
- HMAC Signature。

後端每次使用 Token 都必須驗證簽章及狀態。HMAC Secret 不得暴露給前端。

## 12.3 併發與防超賣

- 以資料庫交易、唯一約束、原子計數或可靠 Queue 保證庫存不超賣。
- 不可以只依賴前端剩餘票數。
- 重複請求不可重複消耗名額。
- 付款逾時遞補必須與庫存更新原子化。

## 12.4 反機器人進階功能

- IP 流量異常偵測。
- 短時間大量請求偵測。
- 裝置或瀏覽器風險訊號。
- 可疑錢包群組分析。
- 風險分數與人工審查。

IP、裝置資訊或行為特徵不能直接等同真人身分；不可單憑單一訊號永久封鎖使用者，必須有申訴／人工檢查流程。

---

# 13. 候補與名額釋出

## 13.1 FastPass 候補

- 依原始有效排隊序號排序。
- 使用者在 WAITING 排隊階段主動離開，或心跳逾時且超過寬限期仍未恢復時，該排隊資格標記為 ABANDONED／EXPIRED，不再保留原佇列位置；下一位有效排隊者可繼續處理。
- 使用者已取得購票資格／座位保留後，單純關閉頁面或斷線不立即釋出票券；付款期限照常倒數。使用者主動取消訂單，或付款期限屆滿仍未付款，才釋出名額。
- 付款逾時或主動取消後釋出名額。
- 依序提供下一位候補者限時購票權。
- 候補者逾時則遞補下一位。
- 每次遞補均記錄原訂單、釋出原因、前後候補順位及時間。

## 13.2 LuckyDraw 候補

- 在同一次可驗證抽籤中產生正取及有序候補名單。
- 候補排序由相同隨機輸入與固定演算法產生。
- 中籤者主動放棄購票資格、明確取消訂單，或付款期限屆滿仍未付款，按原抽籤產生的候補順位遞補。
- 中籤者在付款期間關閉頁面或暫時失聯，不視為立即放棄；其付款期限仍持續計時。
- 不可由主辦方人工任意選擇候補人選。

## 13.3 Hybrid 候補

依活動設定分別管理 FastPass 候補及 Lottery 候補。若名額跨池回流，必須遵守活動起始前公告的規則，並保留變更軌跡。已鎖定抽籤清單後不可靜默修改。

- FastPass 池的排隊離開、主動取消及付款逾時，依 FastPass 規則處理。
- Lottery 池的中籤者主動放棄或付款逾時，依原 Lottery 候補順位處理。
- 已鎖定抽籤名單後，不得把新參與者直接插入原抽籤結果；跨池回流只能依活動事前公告的候補或第二輪機制執行。

## 13.4 名額釋出紀錄

必須記錄活動 ID、票種／座位 ID、原分配池、釋出原因（主動取消、付款逾時、排隊心跳逾時、候補者逾時等）、釋出時間、原使用者／訂單（以權限控制）、新取得資格者、付款狀態及處理交易 ID。

## 13.5 離開、失聯與逾時處理原則

- **排隊中（WAITING）：** 使用者主動按下「離開排隊」時立即取消排隊資格；若只是關閉頁面或網路中斷，後端先等待心跳逾時及寬限期，期間允許以原 Token 恢復。超過寬限期仍未恢復才標記 ABANDONED，釋出佇列處理名額。
- **取得購票資格但尚未建立訂單：** 購票資格有獨立有效期限。使用者主動放棄或資格到期未使用，資格釋出並依原分配模式遞補。
- **已保留票券／建立待付款訂單（RESERVED）：** 關閉頁面、切換 App 或短暫斷線不立即取消保留；付款倒數持續。使用者明確按下取消並確認後，訂單轉為 CANCELLED，座位／名額立即釋出；未付款至期限則轉為 EXPIRED 後釋出。
- **候補者取得遞補資格：** 候補者同樣有獨立購票／付款期限。候補者主動放棄或期限屆滿未完成付款，依原候補順序遞補下一位。
- 所有逾時工作必須由後端執行，並以資料庫交易／原子操作確保訂單狀態、座位庫存及候補遞補一致；重複觸發不得造成重複釋出或超賣。
- 心跳間隔、失聯逾時、寬限期、購票資格有效期及付款期限均由系統設定或活動規則明確公告；Demo 可採可調整的短時間設定，正式活動不得使用未公告的隱藏期限。

---

# 14. 模擬付款、訂單與退款

## 14.1 MVP 付款範圍

第一版只做 Mock Payment，所有相關頁面必須顯示：

**「Demo 模擬付款，不會產生真實金錢交易。」**

不得使用看起來像真實信用卡扣款的假交易紀錄，也不得宣稱已完成真實金流。

## 14.2 訂單流程

1. 使用者取得購票或中籤付款資格。
2. 使用者選擇票區／可用座位；若活動不提供逐席選位，則選擇票種或區域。
3. 後端以原子操作保留對應庫存／座位，建立唯一 Order ID 及 RESERVED 狀態。
4. 建立短效付款期限並顯示倒數。
5. 使用者選擇 Mock Payment 成功或失敗情境，或主動取消訂單。
6. 後端驗證訂單狀態及 Idempotency Key。
7. 付款成功則更新為 SUCCESS 並發行票券；付款失敗依活動規則允許重試或取消。
8. 使用者主動取消時，訂單轉為 CANCELLED 並原子釋出座位／名額。
9. 使用者未付款至期限，訂單轉為 EXPIRED 並原子釋出座位／名額，接續執行候補遞補。
10. 使用者在付款期間離開頁面或失聯，不會自動提前取消訂單；付款期限仍持續倒數。

## 14.3 付款狀態

| 狀態 | 說明 |
|---|---|
| PENDING | 等待付款 |
| SUCCESS | 模擬付款成功 |
| FAILED | 模擬付款失敗 |
| EXPIRED | 付款逾期 |
| REFUNDED | 模擬退款完成 |
| CANCELLED | 訂單取消 |

## 14.4 防止付款偽造

- 前端不得直接更新付款成功狀態。
- 付款操作由後端執行。
- 訂單與付款結果使用唯一識別碼及冪等控制。
- 同一訂單只能產生一次有效付款結果。
- 付款成功與票券發行應透過可靠狀態機／Outbox 或等效機制保持一致。

## 14.5 退款

MVP 只模擬退款狀態。活動取消、付款失敗或其他條件的退款規則須事先公布。真實金流退款列為 FUTURE。

---

# 15. 電子票券與 QR Code 核銷

## 15.1 電子票券資料

票券包含：

- Ticket ID。
- Event ID。
- Ticket Type ID。
- 持有人內部 User ID。
- 票券狀態。
- 發行時間。
- 有效期間。
- 核銷狀態。
- 轉讓版本。

## 15.2 QR Code Token

依技術驗證報告，MVP QR Payload 使用：

- `ticketId`
- 隨機 `nonce`
- `tokenVersion`
- HMAC signature

QR Payload 不包含姓名、電話、電子郵件、DID 或其他個資。HMAC Secret 只在後端。

## 15.3 核銷流程

1. 使用者展示 QR Code。
2. 工作人員掃描。
3. 驗票端將 Token 送至後端。
4. 後端驗證 HMAC、Nonce、Token Version、活動及票券狀態。
5. 以資料庫原子操作將票券由 VALID 更新為 USED。
6. 只有第一筆成功更新的請求回傳 CHECKED_IN。
7. 後續重複掃描回傳 ALREADY_CHECKED_IN。

## 15.4 狀態

| 狀態 | 說明 |
|---|---|
| VALID | 有效 |
| USED / CHECKED_IN | 已核銷 |
| REVOKED | 已撤銷 |
| EXPIRED | 已過期 |
| TRANSFERRED | 已轉讓 |

## 15.5 鏈上與鏈下分工

高頻 QR 掃描與核銷由後端執行，不要求每次掃描都提交鏈上交易。必要票券發行、撤銷或轉讓摘要可以依產品成本及安全需求寫入鏈上。若鏈上狀態與後端狀態不一致，必須進入明確的異常處理流程，不得讓票券自動變成有效。

---

# 16. 官方票券轉讓

## 16.1 目的

讓使用者無法出席時有官方轉讓管道，同時降低非官方高價轉售、假票及重複票券風險。

## 16.2 轉讓規則

主辦方可設定是否開放、最晚轉讓時間、轉讓次數上限、價格上限及是否允許免費轉讓。MVP 可以先做使用者之間的免費官方轉讓；價格上限與交易市場列為後續擴充。

## 16.3 轉讓流程

1. 原持有人提出轉讓。
2. 系統確認票券為有效且未核銷。
3. 新持有人接受轉讓並完成身分／錢包驗證。
4. 以原子流程更新持有人。
5. Token Version 遞增。
6. 舊 QR Token 立即失效。
7. 新持有人取得新 QR Token。
8. 保存轉讓歷史。

## 16.4 合約限制

技術驗證報告中的 `FairDropTicket721.sol` 本地測試包含受控轉讓，並阻止已核銷、撤銷或過期票券轉讓；該合約尚未完成真實 Testnet 部署。正式整合前需再次檢查鏈上與鏈下所有權同步策略。

---

# 17. Meta Earth / ME Network 整合規格

## 17.1 SDK 取得方式

技術驗證時公開 npm registry 對 `meta-earth-js-sdk` 安裝回傳 `ENOVERSIONS`。MVP 必須從官方 GitHub 原始碼取得 SDK，固定至已驗證 Commit：

`a56f3e936396de8689c2fc8667ad7306765eee9f`

官方 Repository：`https://github.com/openmetaearth/meta-earth-js-sdk`

要求：

- 以 Git Commit Pin 或 Submodule 固定版本。
- 保留 SDK 原始來源及版本資訊。
- 不可直接跟隨 `master` 自動更新。
- 升級前重新執行 SDK Smoke Test、ME ID 查詢及 EVM 測試。
- 不得將未發布 npm 套件當成可穩定安裝的相依套件。

## 17.2 Hub 與 EVM 網路設定

技術驗證所觀察：

| 項目 | 測試值 | 用途 |
|---|---|---|
| Hub Network ID | `mechain_400-1` | Hub / 身分查詢等 Hub API |
| EVM Chain ID | `400` | EVM JSON-RPC / Solidity 合約 |
| EVM RPC（測試觀察值） | `http://118.175.0.249:8545` | EVM Testnet 讀取與交易測試 |
| Explorer（測試網） | `https://www.explorer-testnet.me/` | 交易查詢 |

**不可混用 Hub Network ID 與 EVM Chain ID。**

所有端點必須透過環境變數設定，部署時再次核對官方最新文件。不得將測試觀察到的 IP 永久硬編碼在程式碼中。

## 17.3 RPC 執行位置

技術驗證觀察到 EVM RPC 為 HTTP，Hub SDK 內部也使用 HTTP REST endpoint。MVP 必須把 SDK 查詢及 EVM RPC 呼叫放在 Node.js 後端，不得讓 HTTPS 瀏覽器前端直接呼叫 HTTP RPC，以避免 Mixed Content 及端點暴露。

應向官方確認是否提供 HTTPS EVM RPC。取得官方確認前，維持後端代理設計。

## 17.4 SDK 初始化與功能

SDK 初始化使用官方原始碼建置版本。測試報告已驗證：

- SDK `initialize()`。
- SDK 版本查詢。
- Hub Testnet 狀態讀取。
- EVM Chain ID、Block Number、餘額讀取。
- ME ID 地址／DID／子帳戶查詢。
- EVM 合約資訊查詢。

實際產品仍須建立服務層封裝，避免業務邏輯直接依賴 SDK 的內部實作。

## 17.5 Solidity / EVM 路線

測試報告已驗證 Solidity `0.8.x`、`evmVersion: paris` 合約可編譯，並在本地 EVM 執行測試；EVM Testnet 的 `eth_estimateGas` 及合約資訊讀取通過。

FairDrop MVP 正式採 Solidity + EVM，不再同時維護 WASM / Rust 版本，除非未來官方整合需求改變。

## 17.6 真實上鏈狀態

截至技術驗證報告：

- 專用測試錢包 EVM 餘額為 `0 wei`。
- `FairDropProofRegistry.sol` 預估部署 Gas 為 `1,187,055`。
- 真實部署交易尚未廣播。
- 尚無真實合約地址及部署 Transaction Hash。
- Testnet MEC 自助領取方式未確認，已準備向官方申請測試代幣的信件草稿，但尚未寄出。

**Gate C 完成條件：** 取得 Testnet MEC 後，執行部署腳本，成功部署合約、呼叫寫入函式、讀取鏈上資料，並保存真實 Transaction Hash、合約地址、區塊高度及 Explorer 連結。

## 17.7 鏈上／鏈下資料分工

| 資料 | 儲存位置 |
|---|---|
| 使用者個資 | 受保護的鏈下資料庫 |
| 原始 DID、地址關聯及 KYC 回傳資料 | 限權鏈下儲存，依最小化原則保留 |
| 活動詳細資訊 | 鏈下資料庫；重要設定 Hash 可上鏈 |
| FastPass 即時排隊序號 | 後端資料庫／佇列；批次摘要可上鏈 |
| Seed Commitment | ME Network |
| Participant Merkle Root | ME Network |
| 抽籤 Result Root | ME Network |
| Attestation 消耗紀錄／Nullifier | ME Network（依合約設計） |
| QR Token 與 HMAC Secret | 鏈下安全系統，不上鏈 |
| 票券關鍵狀態摘要 | 視成本與需求上鏈 |
| Mock Payment 詳細紀錄 | 鏈下資料庫 |

不得將個資或可直接識別個人的資料寫入公開區塊鏈。

---

# 18. 活動主辦方管理後台

## 18.1 Dashboard

顯示活動總數、報名人數、已分配票數、已付款數、待付款數、候補人數、抽籤狀態、核銷數及鏈上交易狀態。

## 18.2 建立活動

### 基本資料

- 活動名稱、封面、描述、類別、地點、日期、主辦方、聯絡方式。

### 票券資料

- 票種名稱、價格、總數量、每人上限、票券說明及座位資訊（如有）。
- 可設定場館座位分區圖及各區庫存；MVP 使用示意／模擬配置即可，不要求完整複刻小巨蛋或大巨蛋的實際座位圖。
- MVP 至少支援點選票區、顯示票價與剩餘數量；若實作逐席選位，每個座位必須有唯一 Seat ID 及 AVAILABLE／RESERVED／SOLD 狀態。
- 座位圖需清楚標示舞台、區域名稱及可售／保留／售出狀態；不得將示意圖描述為場館官方座位配置。

### 分配設定

- FastPass、Hybrid 或 LuckyDraw。
- Hybrid 的 FastPass／Lottery 初始名額。
- 名額回流規則。
- 每個 ME ID 的申請／購票上限。
- 是否開放候補。

### 時間設定

- 活動開始／結束時間。
- 報名開始／結束時間。
- 開賣時間。
- 抽籤 Seed Commitment 時間。
- 名單鎖定時間。
- 指定外部 Beacon Round 的規則。
- Reveal 時間。
- 結果公布時間。
- 付款期限。

### 進階設定

- 付款期限及購票資格有效期限。
- 排隊心跳逾時及失聯寬限期（系統預設或活動公告值）。
- 是否要求 ME ID。
- 是否允許 FastPass 未成功者進入抽籤池。
- 是否允許名額跨池回流。
- 是否開放轉讓。
- 轉讓次數及價格上限。
- 是否公開參與人數。
- 是否將活動設定及結果摘要錨定至 ME Network。

## 18.3 活動管理

主辦方可查看報名名單、訂單、付款、抽籤、候補、票券、核銷及鏈上狀態；可發布公告及匯出統計。不可直接改寫已鎖定的 Seed、參與名單 Root 或抽籤 Result Root。

---

# 19. 使用者前台

## 19.1 首頁

顯示 FairDrop 品牌、平台介紹、熱門演唱會、即將開放、正在報名、即將開賣、抽籤結果及活動分類。

## 19.2 活動列表

支援關鍵字搜尋、活動類別、日期、地點、分配模式及活動狀態篩選。

活動卡片顯示封面、名稱、日期、地點、票價、分配模式、活動狀態及報名時間。

## 19.3 活動詳細頁

顯示活動介紹、場地、日期、票種、價格、分配規則、ME ID 要求、報名／開賣時間、付款規則、候補規則、轉讓政策、主辦方資訊及抽籤驗證方式。

## 19.4 個人中心

顯示錢包連線狀態、ME ID 查詢狀態、我的活動、報名紀錄、訂單、付款、票券、候補、轉讓及通知。

## 19.5 活動狀態

| 狀態 | 顯示文字 |
|---|---|
| DRAFT | 尚未發布 |
| UPCOMING | 即將開始 |
| REGISTRATION_OPEN | 報名中 |
| SALES_OPEN | 售票中 |
| REGISTRATION_CLOSED | 報名已截止 |
| DRAWING | 抽籤進行中 |
| RESULT_PUBLISHED | 結果已公布 |
| PAYMENT_OPEN | 付款中 |
| SOLD_OUT | 已售完 |
| COMPLETED | 活動已結束 |
| CANCELLED | 活動已取消 |

---

# 20. 平台管理員後台

## 20.1 管理功能

- 使用者管理。
- 主辦方審核。
- 活動審核及停用。
- 檢舉與爭議管理。
- 交易佇列監控。
- 鏈上交易狀態監控。
- Attester 狀態及授權金鑰輪替紀錄。
- 系統操作稽核。

## 20.2 權限限制

管理員不得直接修改已完成抽籤的 Seed、參與名單 Root 或中籤結果。任何例外處理均須記錄操作者、權限、理由、時間與結果，重要操作應採多角色審批。

---

# 21. 非 MVP 範圍聲明

本版本不規劃或新增 AI 活動建立助手、AI 異常行為分析、AI 活動客服、AI 數據分析等功能。開發資源集中於既有三種分配模式、ME ID／Attester、可驗證抽籤、ME Network 鏈上證據、排隊與候補、座位分區及付款逾時／主動取消／失聯處理。

---

# 22. 通知系統

## 22.1 通知類型

- 活動即將開始。
- 報名成功。
- 排隊資格確認／恢復。
- 取得購票資格。
- 排隊資格即將失效（如適用）。
- 抽籤即將截止。
- 抽籤結果公布。
- 中籤／候補／未中籤通知。
- 付款即將逾期。
- 訂單已主動取消／付款逾期及名額已釋出。
- 候補者取得購票期限及即將逾期提醒。
- 付款成功／失敗。
- 票券建立。
- 候補遞補。
- 票券轉讓成功。
- 活動取消或異動。
- 鏈上交易待確認／成功／失敗。

## 22.2 通知方式

MVP：站內通知、Toast、個人中心通知列表。  
進階：Email、Web Push、手機推播。

---

# 23. 資料庫設計

建議使用 PostgreSQL。以下為概念 Schema，正式實作需依關聯、唯一約束、索引及資料保留政策調整。

## 23.1 users

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | UUID | 使用者 ID |
| display_name | VARCHAR | 顯示名稱 |
| role | VARCHAR | PARTICIPANT / ORGANIZER / ADMIN |
| created_at | TIMESTAMP | 建立時間 |

## 23.2 wallet_accounts

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | UUID | 記錄 ID |
| user_id | UUID | 使用者 ID |
| me_address | VARCHAR | ME 地址 |
| evm_address | VARCHAR | 對應 EVM 地址 |
| address_type | VARCHAR | 帳戶型態 |
| verified_at | TIMESTAMP | 驗證時間 |

同一使用者可能有主帳戶及綁定子帳戶；必須透過 ME ID 查詢及 DID 歸一化，不可把每個錢包地址直接當成不同真人。

## 23.3 identity_verifications

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | UUID | 記錄 ID |
| user_id | UUID | 使用者 ID |
| did_reference_hash | VARCHAR | DID 參照的安全雜湊／代碼 |
| verification_status | VARCHAR | ACTIVE / INACTIVE / UNKNOWN |
| kyc_level | VARCHAR | 僅在業務需要及有授權時保存 |
| checked_at | TIMESTAMP | 查詢時間 |
| source | VARCHAR | ME SDK / DEMO |

不可在一般 Log 或公開 API 回傳完整 DID、pubkey 或非必要 KYC 欄位。

## 23.4 events

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | UUID | 活動 ID |
| organizer_id | UUID | 主辦方 ID |
| title | VARCHAR | 活動名稱 |
| description | TEXT | 活動描述 |
| cover_image | TEXT | 活動封面 |
| venue | VARCHAR | 活動地點 |
| event_date | TIMESTAMP | 活動日期 |
| allocation_mode | VARCHAR | FASTPASS / HYBRID / LUCKYDRAW |
| status | VARCHAR | 活動狀態 |
| settings_hash | VARCHAR | 活動設定摘要 |
| created_at | TIMESTAMP | 建立時間 |

## 23.5 ticket_types

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | UUID | 票種 ID |
| event_id | UUID | 活動 ID |
| name | VARCHAR | 票種名稱 |
| price | DECIMAL | 模擬價格 |
| total_quantity | INTEGER | 總數量 |
| max_per_user | INTEGER | 每人上限 |

## 23.6 allocation_pools

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | UUID | 分配池 ID |
| event_id | UUID | 活動 ID |
| ticket_type_id | UUID | 票種 ID |
| pool_type | VARCHAR | FASTPASS / LOTTERY |
| initial_quantity | INTEGER | 初始數量 |
| current_quantity | INTEGER | 當前可分配數量 |
| allocated_quantity | INTEGER | 已分配數量 |

## 23.7 registrations

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | UUID | 報名 ID |
| event_id | UUID | 活動 ID |
| user_id | UUID | 使用者 ID |
| participant_key | VARCHAR | 活動專屬識別碼（唯一約束） |
| status | VARCHAR | 報名狀態 |
| registered_at | TIMESTAMP | 報名時間 |

建議唯一約束：`(event_id, participant_key)`。

## 23.8 attestations

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | UUID | Attestation ID |
| event_id | UUID | 活動 ID |
| participant_nullifier | VARCHAR | 活動專屬 Nullifier |
| subject_address | VARCHAR | 接收地址 |
| signer_key_id | VARCHAR | Attester 金鑰版本識別 |
| signature | TEXT | 簽章資料（依安全政策保存） |
| expires_at | TIMESTAMP | 到期時間 |
| consumed_tx_hash | VARCHAR | 消耗交易 Hash |
| status | VARCHAR | ISSUED / CONSUMED / REVOKED / EXPIRED |

## 23.9 queues

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | UUID | 排隊 ID |
| event_id | UUID | 活動 ID |
| participant_key | VARCHAR | 活動專屬使用者識別 |
| queue_number | BIGINT | 後端序號 |
| queue_token_hash | VARCHAR | Token Hash，不保存明文 Token |
| status | VARCHAR | 排隊狀態 |
| created_at | TIMESTAMP | 建立時間 |

建議唯一約束：`(event_id, participant_key)` 及 `(event_id, queue_number)`。

## 23.10 lottery_runs

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | UUID | 抽籤 ID |
| event_id | UUID | 活動 ID |
| participant_root | VARCHAR | 參與者 Merkle Root |
| seed_commitment | VARCHAR | Seed Commitment |
| beacon_name | VARCHAR | 隨機信標名稱 |
| beacon_round | VARCHAR | 預先指定輪次 |
| algorithm_version | VARCHAR | 演算法版本 |
| result_root | VARCHAR | 結果 Merkle Root |
| status | VARCHAR | 抽籤狀態 |
| tx_hash | VARCHAR | 鏈上交易 Hash |

## 23.11 lottery_results

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | UUID | 結果 ID |
| lottery_id | UUID | 抽籤 ID |
| participant_key | VARCHAR | 活動專屬識別 |
| result_type | VARCHAR | WINNER / WAITLIST |
| rank | INTEGER | 順位 |
| payment_status | VARCHAR | 付款狀態 |

## 23.12 orders

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | UUID | 訂單 ID |
| user_id | UUID | 使用者 ID |
| event_id | UUID | 活動 ID |
| total_amount | DECIMAL | 模擬金額 |
| status | VARCHAR | 訂單狀態 |
| idempotency_key | VARCHAR | 冪等鍵 |
| expires_at | TIMESTAMP | 付款期限 |

## 23.13 payments

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | UUID | 付款 ID |
| order_id | UUID | 訂單 ID |
| amount | DECIMAL | 模擬金額 |
| payment_method | VARCHAR | MOCK |
| status | VARCHAR | 付款狀態 |
| paid_at | TIMESTAMP | 模擬付款時間 |

## 23.14 tickets

| 欄位 | 型別 | 說明 |
|---|---|---|
| id | UUID | 票券 ID |
| event_id | UUID | 活動 ID |
| order_id | UUID | 訂單 ID |
| owner_user_id | UUID | 持有人 |
| token_version | INTEGER | QR Token 版本 |
| ticket_status | VARCHAR | VALID / USED / REVOKED / EXPIRED |
| checked_in_at | TIMESTAMP | 核銷時間 |
| contract_token_id | VARCHAR | 若有鏈上票券則記錄 Token ID |

## 23.15 transfers

記錄票券 ID、原持有人、新持有人、狀態、轉讓時間、原／新 Token Version 及相關鏈上交易（如有）。

## 23.16 check_ins

記錄票券 ID、活動 ID、掃描端識別、核銷結果、時間及冪等請求 ID；不得保存 QR 明文秘密。

## 23.17 blockchain_records

記錄事件 ID、紀錄類型、資料 Hash、鏈 ID、合約地址、交易 Hash、區塊高度、交易狀態、重試次數及建立時間。

## 23.18 audit_logs

記錄操作者、角色、操作類型、目標 ID、變更摘要、原因、時間及來源。敏感欄位須遮罩。

---

# 24. 智能合約設計

## 24.1 合約路線

MVP 採 Solidity + EVM。技術驗證已對下列合約完成編譯及本地測試，但尚未完成真實 Testnet 部署：

- `FairDropProofRegistry.sol`
- `FairDropTicket721.sol`

## 24.2 FairDropProofRegistry

責任：

- 活動註冊及活動設定 Hash。
- Seed Commitment。
- Participant Merkle Root 鎖定。
- Result Merkle Root 記錄。
- Attester 授權及輪替。
- `consumeAttestation`：驗證授權簽章及消耗一次性 Nullifier。
- `getEventProofData`：查詢活動公開驗證資料。
- 重要狀態變更發出 Events。

技術驗證報告已使用 `registerEvent`、`consumeAttestation`、`getEventProofData` 等流程進行本地測試。正式 ABI 與函式參數必須以專案實際合約原始碼為準，不可在未檢視程式碼前自行假設。

## 24.3 FairDropTicket721

責任：

- 發行票券 Token。
- 查詢票券狀態。
- 撤銷票券。
- 官方受控轉讓。
- 阻止已核銷、過期或撤銷票券轉讓。
- 發出轉讓及狀態變更 Events。

MVP 可以將鏈上票券作為後續擴充；在合約尚未部署前，前端不得顯示正式 NFT 已發行。

## 24.4 合約安全要求

- 使用 OpenZeppelin 或經審查的成熟元件。
- 明確管理者／Attester 權限。
- 防止重複活動 ID。
- 鎖定後禁止覆寫 Seed Commitment、Participant Root、Result Root。
- Nullifier 只能消耗一次。
- 撤銷 Attester 後舊簽章不得再被接受（需定義撤銷生效時間及活動處理方式）。
- 防止重入、重放及未授權操作。
- 重要操作發出 Event。
- 進行單元測試及 Testnet 整合測試。
- 未經第三方安全審計，不得宣稱合約已具商用安全保證。

## 24.5 上鏈驗收

必須完成：

1. Testnet 錢包取得足夠測試代幣。
2. 成功部署 `FairDropProofRegistry`。
3. 成功部署或驗證 `FairDropTicket721`（依 MVP 票券選擇）。
4. 執行 `registerEvent` 或對應註冊寫入。
5. 寫入抽籤承諾／Root 或 Attestation 消耗紀錄。
6. 查詢鏈上資料與預期相符。
7. 保存合約地址、Transaction Hash、區塊高度及 Explorer URL。

---

# 25. 系統技術架構與專案結構

## 25.1 建議技術選型

| 模組 | 建議技術 |
|---|---|
| Frontend | Next.js / React |
| Language | TypeScript |
| Styling | Tailwind CSS |
| UI Components | shadcn/ui（可選） |
| Backend | Node.js / NestJS 或 Express |
| Database | PostgreSQL |
| ORM | Prisma |
| Queue / Cache | Redis（可依負載需求） |
| Real-time | WebSocket / SSE |
| ME SDK | 官方 GitHub 原始碼，固定 Commit `a56f3e9...` |
| Blockchain | ME EVM Testnet |
| Smart Contract | Solidity 0.8.x，測試設定 `evmVersion: paris` |
| Contract Library | OpenZeppelin |
| EVM Client | ethers.js v6 或 viem（以 SDK 相容性測試決定） |
| Hash | Node.js crypto / Web Crypto API |
| Merkle Tree | 經測試的 Merkle Library 或專案自有固定實作 |
| Random Beacon | drand 或經驗證的公開隨機信標 |
| QR Code | QR Code Library |
| Authentication | Wallet Signature + Nonce + Session |
| Deployment | Docker / Vercel / 雲端服務 |

## 25.2 SDK 安裝及鎖版

不要使用未發布的 npm 套件假設。依技術驗證方式從官方 GitHub 取得並建置：

```bash
git clone https://github.com/openmetaearth/meta-earth-js-sdk.git vendor/meta-earth-js-sdk
cd vendor/meta-earth-js-sdk
# 檢出已驗證的固定 Commit
git checkout a56f3e936396de8689c2fc8667ad7306765eee9f
npm install
npm run build
```

正式專案應記錄 SDK 來源、Commit、建置步驟及依賴版本。以上命令需依 Repository 實際指令調整，不得將未測試的安裝命令直接視為成功。

## 25.3 系統架構

```mermaid
flowchart TD
    U[Participant / Organizer / Admin] --> FE[Next.js Frontend]
    FE --> API[Node.js Backend API]
    FE --> WALLET[ME Wallet / Signature]
    API --> AUTH[Auth & Session Service]
    API --> ID[ME ID Verification Service]
    ID --> SDK[Meta Earth JS SDK]
    API --> ATT[Attester Service]
    ATT --> CONTRACT[FairDrop EVM Contracts]
    API --> EVENT[Event Service]
    API --> FAST[FastPass Queue Engine]
    API --> LOT[Lottery Engine]
    API --> PAY[Mock Payment Service]
    API --> TICKET[Ticket & Check-in Service]
    LOT --> BEACON[External Random Beacon]
    LOT --> MERKLE[Canonical Merkle Builder]
    EVENT --> DB[(PostgreSQL)]
    FAST --> DB
    LOT --> DB
    PAY --> DB
    TICKET --> DB
    CONTRACT --> ME[ME Network EVM]
    ME --> VERIFY[Public Verification]
    LOT --> VERIFY
```

## 25.4 系統原則

- ME SDK 及 HTTP RPC 呼叫由後端執行。
- 不把私鑰、HMAC Secret 或 Attester Secret 暴露到前端。
- 使用者登入需有 Nonce 簽章驗證及 Session。
- 所有重要資格檢查由後端執行。
- 前端不得決定排隊序號、抽籤結果或付款狀態。
- 抽籤輸入及演算法版本固定並可重現。
- 區塊鏈保存重要公開驗證資料，個資及高頻狀態留在鏈下。
- 鏈上交易採用可靠重試／Outbox 模式，避免重複寫入。

## 25.5 建議目錄結構

```text
fairdrop/
├─ apps/
│  ├─ web/                 # Next.js 前端
│  └─ api/                 # Node.js 後端
├─ packages/
│  ├─ shared/              # 共用型別、Schema、常數
│  ├─ me-sdk-adapter/      # Meta Earth SDK 封裝
│  ├─ lottery/             # 抽籤及驗證演算法
│  ├─ fastpass/            # 排隊與分配引擎
│  └─ ticketing/           # 票券、QR、轉讓
├─ contracts/
│  ├─ FairDropProofRegistry.sol
│  ├─ FairDropTicket721.sol
│  └─ test/
├─ scripts/
│  ├─ deploy-testnet.ts
│  └─ verify-deployment.ts
├─ poc/
│  ├─ me-sdk-smoke-test/
│  ├─ identity-query/
│  └─ lottery/
├─ docs/
│  ├─ PRD.md
│  ├─ ME_TECH_VERIFICATION_REPORT.md
│  └─ ME_OFFICIAL_QUESTIONS.md
├─ prisma/
├─ tests/
├─ .env.example
├─ package.json
└─ README.md
```

此為建議目錄結構。Agent 應優先沿用已完成測試的 PoC 核心程式碼，不可無故另寫一套邏輯或刪除測試證據。

---

# 26. API 設計

以下是正式 API 的建議路徑；實際實作可調整，但必須維持權限、狀態及錯誤語意一致。

## 26.1 Authentication / Identity

| Method | Endpoint | 說明 |
|---|---|---|
| POST | `/api/auth/nonce` | 取得登入 Nonce |
| POST | `/api/auth/verify-signature` | 驗證錢包簽章 |
| GET | `/api/auth/me` | 取得目前使用者 |
| POST | `/api/identity/me-id/verify` | 後端查詢 ME ID |
| GET | `/api/identity/status` | 查詢登入者身分驗證狀態 |

## 26.2 Events

| Method | Endpoint | 說明 |
|---|---|---|
| GET | `/api/events` | 活動列表 |
| GET | `/api/events/:id` | 活動詳細資訊 |
| POST | `/api/events` | 建立活動 |
| PUT | `/api/events/:id` | 修改活動（依狀態限制） |
| POST | `/api/events/:id/publish` | 發布活動 |
| GET | `/api/events/:id/statistics` | 活動統計 |

## 26.3 Registration / FastPass

| Method | Endpoint | 說明 |
|---|---|---|
| POST | `/api/events/:id/register` | 活動報名 |
| POST | `/api/events/:id/queue` | 加入 FastPass 佇列 |
| GET | `/api/events/:id/queue/status` | 查詢排隊狀態 |
| POST | `/api/events/:id/purchase` | 使用有效購票資格建立訂單 |

## 26.4 Lottery

| Method | Endpoint | 說明 |
|---|---|---|
| POST | `/api/events/:id/lottery/register` | 參加抽籤 |
| GET | `/api/events/:id/lottery` | 查詢抽籤設定及狀態 |
| POST | `/api/events/:id/lottery/lock` | 鎖定名單（授權服務） |
| POST | `/api/events/:id/lottery/execute` | 執行抽籤（授權服務） |
| GET | `/api/events/:id/lottery/results` | 查詢結果 |
| GET | `/api/events/:id/lottery/verify-bundle` | 取得公開驗證 Bundle |
| GET | `/api/events/:id/lottery/proof/:participantId` | 取得個人 Merkle Proof |

抽籤執行及名單鎖定 API 不得向一般使用者開放。

## 26.5 Orders / Payments

| Method | Endpoint | 說明 |
|---|---|---|
| POST | `/api/orders` | 建立訂單 |
| GET | `/api/orders/:id` | 查詢訂單 |
| POST | `/api/orders/:id/mock-payment` | 模擬付款 |
| POST | `/api/orders/:id/cancel` | 取消訂單 |
| POST | `/api/orders/:id/mock-refund` | 模擬退款 |

## 26.6 Tickets / Transfers / Check-in

| Method | Endpoint | 說明 |
|---|---|---|
| GET | `/api/tickets` | 查詢我的票券 |
| GET | `/api/tickets/:id` | 票券詳細資訊 |
| POST | `/api/tickets/:id/transfer` | 申請轉讓 |
| POST | `/api/transfers/:id/accept` | 接受轉讓 |
| POST | `/api/check-in/verify` | 驗證並核銷 QR Token |

## 26.7 Blockchain

| Method | Endpoint | 說明 |
|---|---|---|
| GET | `/api/blockchain/records/:eventId` | 查詢活動鏈上紀錄 |
| GET | `/api/blockchain/transactions/:txHash` | 查詢交易狀態 |
| GET | `/api/blockchain/network-status` | 查詢目前網路狀態 |

---

# 27. 安全性、隱私與信任邊界

## 27.1 Wallet Authentication

- 使用 Nonce 簽章登入。
- Nonce 一次性使用並有期限。
- 驗證簽章地址與 Session 綁定。
- 不得要求或保存使用者助記詞及私鑰。

## 27.2 Attester Security

- Attester Private Key 不得放在前端。
- 正式環境建議 KMS／HSM 或隔離簽署服務。
- 簽章綁定 chainId、contract、eventId、purpose、nullifier、expiry 及 nonce。
- 合約只接受授權 Attester。
- Attester 必須有輪替及撤銷機制。
- 簽發與消耗紀錄須可稽核。
- Attester 服務故障時不得退化成無驗證放行。

## 27.3 抽籤安全

- Seed Commitment 在結果產生前公開固定。
- 參與者名單截止後鎖定。
- 外部隨機 Round 預先固定。
- Beacon 證明必須驗證。
- 演算法版本不可事後修改。
- 抽籤結果可由第三方重算。
- 缺漏 Reveal 或 Beacon 驗證失敗依事前規則取消。

## 27.4 排隊與訂單安全

- HMAC Token 不可由前端偽造。
- Queue Sequence 由後端原子分配。
- 訂單使用 Idempotency Key。
- 付款狀態只能由後端更新。
- 庫存保留、釋出及遞補必須原子化。

## 27.5 Ticket Security

- QR Token 不含個資。
- Token 含 nonce、version 及 HMAC。
- 核銷由後端原子更新。
- 轉讓後提高 Token Version，舊碼失效。
- 已核銷、撤銷或過期票券不得轉讓。

## 27.6 隱私

- 不在鏈上存放姓名、身分證字號、電話、電子郵件、完整生日或原始 DID。
- 公開參與者資料使用活動專屬匿名識別碼。
- 只保留必要的 ME ID 查詢結果與狀態。
- 敏感欄位加密及限制存取。
- Log 必須遮罩地址、DID、簽章及 Token。
- 提供資料保存及刪除政策。

## 27.7 鏈上失敗處理

- RPC 中斷、交易逾時、交易失敗及交易待確認必須有不同狀態。
- 不得在交易送出時就顯示 Confirmed。
- 使用 Outbox／重試佇列及冪等識別防止重複寫入。
- 交易尚未確認前，前端顯示 Pending。
- 若鏈上與鏈下狀態不一致，進入異常處理流程。

---

# 28. UI/UX 設計需求

## 28.1 整體視覺

採現代活動票券與 Web3 Dashboard 風格：深色或淺色背景、紫／藍色品牌色、清楚狀態標籤、卡片式資訊及 Responsive Design。避免過度霓虹、過小文字及隱藏重要操作。

## 28.2 頁面清單

### 使用者前台

1. `/` — 首頁
2. `/events` — 活動列表
3. `/events/:id` — 活動詳細頁
4. `/events/:id/register` — 活動報名
5. `/events/:id/queue` — 排隊畫面
6. `/events/:id/lottery` — 抽籤資訊
7. `/events/:id/result` — 抽籤結果
8. `/verify/lottery/:id` — 公開抽籤驗證
9. `/my/tickets` — 我的票券
10. `/my/orders` — 我的訂單
11. `/my/profile` — 個人中心
12. `/my/notifications` — 通知中心

### 主辦方

13. `/organizer/dashboard` — 主辦方首頁
14. `/organizer/events` — 活動管理
15. `/organizer/events/create` — 建立活動
16. `/organizer/events/:id` — 活動管理詳細頁
17. `/organizer/events/:id/participants` — 參與者管理
18. `/organizer/events/:id/lottery` — 抽籤管理
19. `/organizer/events/:id/tickets` — 票券管理
20. `/organizer/events/:id/statistics` — 統計資料

### 平台管理員

21. `/admin` — 管理員首頁
22. `/admin/users` — 使用者管理
23. `/admin/organizers` — 主辦方管理
24. `/admin/events` — 活動審核
25. `/admin/logs` — 系統紀錄
26. `/admin/attesters` — Attester 管理（受限權限）

## 28.3 必要互動

- 錢包連接及斷線狀態。
- ME ID 查詢中、成功、無綁定、錯誤及服務中斷狀態。
- 活動倒數。
- 排隊資格狀態（不顯示排隊序號，見 §7.5）。
- 抽籤中、已完成、取消及驗證失敗狀態。
- 中籤、候補及未中籤畫面。
- Mock Payment 明確標示。
- 交易 Pending、Confirmed、Failed 狀態。
- QR Code 有效、已使用及失效狀態。

---

# 29. 系統非功能性需求

## 29.1 效能

- 一般頁面須快速載入。
- 活動列表支援分頁及快取。
- 排隊與庫存操作使用原子操作。
- 抽籤執行不應阻塞一般瀏覽請求。
- 大量操作使用 Queue／Background Worker。

## 29.2 一致性

- 不可超賣。
- 不可讓同一活動同一 participant key 超過規定上限。
- 不可重複消耗 Nullifier。
- 不可重複付款。
- 不可重複核銷。
- 票券轉讓時舊 Token 必須失效。
- Hybrid 各分配池加總不得超過總票數。

## 29.3 可維護性

- 前後端模組分離。
- SDK 使用 Adapter 封裝。
- 智能合約與應用服務分離。
- 重要邏輯有單元及整合測試。
- API 有規格文件。
- 環境變數集中管理。
- 重要交易有稽核紀錄。

## 29.4 可擴充性

保留多場次、多票種、多活動類型、真實金流、多語言、NFT／SBT、動態 QR Code、ZKP、更多隨機信標及手機 App 的擴充空間。

## 29.5 可觀測性

必須記錄 API 延遲、Queue 長度、付款逾時數、核銷失敗、RPC 錯誤、交易重試、Attester 簽發／拒絕及抽籤驗證失敗。Log 不得包含私鑰、助記詞、完整 DID 或 QR Secret。

---

# 30. Demo 展示情境

主要使用演唱會作為展示場景。所有活動及金額皆為 Demo 資料。

## 30.1 Demo 活動

活動名稱：`FAIRDROP LIVE 2026`  
類型：演唱會  
地點：台北（Demo）  
總票數：1,000 張（展示可縮小為 100 張）  
票價：NT$ 3,800（模擬價格）  
每人最多購買：2 張  
付款：Mock Payment。

## 30.2 Demo A：FastPass

- 建立 10 張測試票。
- 模擬 120 筆有效請求及重複請求。
- 於稽核紀錄／測試輸出驗證後端單調遞增序號（購票者畫面不顯示序號，見 §7.5）。
- 前 10 名保留票券。
- 其餘進入候補。
- 模擬付款逾時並自動遞補。
- 展示零超賣及 HMAC Token 無法竄改。

## 30.3 Demo B：Hybrid

- 總票數 100。
- FastPass 初始 70 張。
- Lottery 初始 30 張。
- 模擬 68 張 FastPass 完成付款、2 張逾時。
- 2 張回流抽籤池，最後 32 張抽籤。
- 已獲 FastPass 票券者排除於抽籤。
- 展示總票數不超過 100 且跨池無重複獲票。

## 30.4 Demo C：LuckyDraw

- 500 位 Demo 參與者。
- 100 位正取、50 位候補。
- 展示 Seed Commitment、Participant Root、外部 Beacon Round、抽籤結果 Root。
- 顯示公開驗證 Bundle。
- 執行第三方 CLI，重算出完全相同的正取及候補名單。

## 30.5 Demo D：付款及候補

- 中籤者取得付款資格。
- 模擬付款成功。
- 另一位中籤者逾時。
- 系統取消逾時訂單並釋出名額。
- 第一順位候補者遞補並完成模擬付款。

## 30.6 Demo E：電子票券與核銷

- 付款成功後產生電子票券。
- 顯示 QR Code。
- 驗票端掃描並驗證 HMAC。
- 第一次核銷成功。
- 多個掃描端同時重掃同一票券，僅一筆成功，其餘顯示已核銷。

## 30.7 Demo F：官方轉讓

- 原持有人提出轉讓。
- 新持有人接受。
- Token Version 遞增。
- 舊 QR Token 失效。
- 新 QR Token 有效。
- 已核銷票券不能轉讓。

## 30.8 Demo G：ME Network 鏈上證據

在真實 Testnet 部署完成後展示：

- 合約地址。
- 活動註冊交易 Hash。
- Seed Commitment 或 Merkle Root 寫入交易。
- Attestation 消耗紀錄。
- 從 Explorer 查詢交易。

若尚未取得 Testnet MEC，必須明確展示「尚未完成真實部署」，不可用本地交易或假 Hash 替代。

---

# 31. 開發階段與優先順序

## Phase 0：技術驗證 PoC（已執行，仍有一項 Blocker）

已完成項目（以技術驗證報告為依據）：

- SDK GitHub 來源建置及初始化。
- Hub Testnet、EVM Testnet 讀取。
- ME ID 查詢及主／子帳戶歸一化。
- Solidity 合約編譯及本地 EVM 測試。
- Commit-Reveal／Merkle／第三方驗證 CLI 測試。
- FastPass／Hybrid／Mock Payment／QR 核銷本地測試。

尚未完成：

- 取得 Testnet MEC。
- 真正部署合約。
- 真正執行合約寫入交易。
- 取得交易 Hash、合約地址及 Explorer 證據。
- 官方書面確認 ME ID 第三方授權／鏈上驗證等問題。

## Phase 1：基礎架構

- 初始化正式專案。
- 建立前端、後端及資料庫。
- 接入已鎖定版本的 ME SDK Adapter。
- 建立登入、錢包簽章及 Session。
- 建立活動列表與詳細頁。

## Phase 2：ME ID 與 Attester

- 整合官方 SDK 查詢。
- 歸一化主／子帳戶 DID。
- 建立活動專屬 participant key。
- 建立 Attester 簽發服務。
- 整合合約 `consumeAttestation`。
- 測試重放、過期、撤銷及重複 Nullifier。

## Phase 3：活動管理

- 主辦方建立活動。
- 設定票種及庫存。
- 設定三種分配模式。
- 設定時間、付款及候補規則。
- 活動發布與狀態管理。

## Phase 4：FastPass

- 後端 Queue。
- HMAC Token。
- 原子庫存分配。
- 訂單保留。
- 付款逾時。
- 候補遞補。
- 併發及零超賣測試。

## Phase 5：LuckyDraw

- Seed Commitment。
- 參與者 Canonical Sorting。
- Merkle Root。
- 指定未來 drand Round。
- Beacon Proof 驗證。
- Reveal。
- 確定性抽籤。
- 正取及候補。
- 公開 Bundle 與 CLI。

## Phase 6：Hybrid

- FastPass 與 Lottery 雙池。
- 跨池排他。
- 逾時名額回流。
- 抽籤名單鎖定規則。
- 總票數不變量測試。

## Phase 7：Mock Payment 與票券

- Mock Payment。
- 訂單狀態機。
- 電子票券。
- HMAC QR Token。
- 原子核銷。
- 官方轉讓及舊 Token 失效。

## Phase 8：ME Network 真實部署

- 取得官方 Testnet MEC。
- 核對最新 RPC、Chain ID 及網路設定。
- 執行部署腳本。
- 部署 Proof Registry。
- 執行真實合約寫入及查詢。
- 視 MVP 範圍部署 Ticket721。
- 保存真實交易證據。

## Phase 9：整合及進階功能

- 主辦方 Dashboard。
- 管理員後台。
- 通知系統。
- 活動統計。
- 轉讓 UI。

## Phase 10：測試與部署

- 單元測試。
- 整合測試。
- 端對端測試。
- 智能合約測試。
- 併發／負載測試。
- 權限與安全測試。
- Demo 環境部署。
- README、操作手冊及架構圖。

---

# 32. 驗收標準

## 32.1 Wallet / ME ID

- [ ] 使用者可以透過錢包簽章登入。
- [ ] Nonce 一次性且會過期。
- [ ] 後端能查詢 ME ID。
- [ ] 未綁定地址回傳未驗證狀態，不得錯誤放行。
- [ ] 斷網及錯誤地址顯示明確錯誤，不得視為未綁定後放行。
- [ ] 同一 DID 主帳戶及已綁定子帳戶產生相同活動 participant key。
- [ ] 不同活動產生不同活動專屬識別碼。
- [ ] Attestation 限定 event、chain、contract、purpose 及期限。
- [ ] 相同 Nullifier 無法重複消耗。

## 32.2 FastPass

- [ ] 開賣前不能取得購票資格。
- [ ] 排隊序號由後端產生。
- [ ] 前端無法修改 HMAC Token 序號。
- [ ] 重複請求不能重複取得名額。
- [ ] 併發情況不超賣。
- [ ] 付款逾時能安全釋出並遞補。

## 32.3 Hybrid

- [ ] 可設定兩種初始名額。
- [ ] 初始名額總和不超過總票數。
- [ ] FastPass 成功購票者依規則排除於抽籤。
- [ ] 逾時名額依事前公告政策回流。
- [ ] 抽籤鎖定後不允許靜默更改名單。
- [ ] 最終有效票數不超過活動總量。

## 32.4 LuckyDraw

- [ ] 使用者可報名且重複 ME ID 被拒絕。
- [ ] 報名截止後名單鎖定。
- [ ] Seed Commitment 可驗證。
- [ ] 外部 Beacon Round 是事先固定。
- [ ] Beacon Proof 驗證成功。
- [ ] Canonical Participant Root 可重算。
- [ ] 抽籤結果可重現。
- [ ] 正取及候補不重複。
- [ ] Reveal 缺失或錯誤會按規則取消。
- [ ] 第三方 CLI 可驗證結果。

## 32.5 Mock Payment / Ticket

- [ ] 頁面明確標示模擬付款。
- [ ] 前端不能偽造 SUCCESS。
- [ ] 同一訂單不可重複付款。
- [ ] 付款逾時釋出名額。
- [ ] 付款成功才發行票券。
- [ ] QR Payload 不含個資。
- [ ] HMAC、Nonce 及 Token Version 驗證有效。
- [ ] 同一張票併發核銷只有一筆成功。
- [ ] 轉讓後舊 QR Token 失效。
- [ ] 已核銷票券不可再次轉讓。

## 32.6 ME Network

- [ ] SDK 來源及 Commit 已鎖定。
- [ ] Hub Network ID 與 EVM Chain ID 未混用。
- [ ] RPC 由後端呼叫。
- [ ] 合約成功編譯。
- [ ] 合約成功部署到 ME EVM Testnet。
- [ ] 至少一筆真實合約寫入交易成功。
- [ ] 交易 Hash 可在 Explorer 查詢。
- [ ] 合約讀取資料與預期一致。
- [ ] 鏈上交易狀態正確顯示 Pending／Confirmed／Failed。
- [ ] 未將本地 EVM 測試冒充 Testnet 交易。
- [ ] 未將個資寫入公開鏈。

## 32.7 UI / Organizer

- [ ] 三種活動模式可由主辦方建立及設定。
- [ ] 使用者能完成活動參與流程。
- [ ] 主辦方能查看訂單、票券及抽籤狀態。
- [ ] 公開驗證頁能下載驗證 Bundle。
- [ ] 所有錯誤狀態均有明確提示。

---

# 33. 未來擴充方向

## 33.1 真實金流

可評估信用卡、電子支付或其他合法金流服務，需額外處理付款爭議、退款、對帳與服務商規範。

## 33.2 NFT / SBT 電子票券

可擴充 NFT Ticket、不可轉讓票券或受控轉讓票券。是否採 NFT 應以實際產品成本、使用者體驗及合約安全為依據，不為了 Web3 而強制每張票上鏈。

## 33.3 動態 QR Code

定期更新 Token、短效簽章及核銷端防重放，以降低截圖轉傳風險。需考慮網路中斷時的現場備援。

## 33.4 多方共同抽籤

未來可採多方 Commit-Reveal、Threshold Randomness 或 VRF，降低單一主辦方或服務者操控隨機輸入的可能性。

## 33.5 零知識證明（ZKP）

可研究不公開完整個資，只證明使用者符合特定活動資格。但需選擇支援所需證明系統的憑證格式及密碼學實作；ME ID 查詢本身不等於 ZKP。

## 33.6 主辦方信譽系統

記錄歷史活動完成率、取消率、退款處理、使用者評價及履約狀態。

## 33.7 多場次活動

支援多天演唱會、不同場次、不同票價、跨場次限制及同一使用者持票總量管理。

## 33.8 官方二手票券市場

支援價格上限、官方轉讓、轉讓歷史、新舊票券狀態同步及反詐騙流程。

## 33.9 隨機信標升級

若 ME Network 未來提供官方 VRF 或 Randomness Oracle，可評估取代／補充外部 drand；整合前必須完成文件審查、密碼學驗證及 Testnet 測試。

---

# 34. AI Coding Agent 開發指示

本文件為 FairDrop v2.0 的正式產品需求依據。Agent 必須優先沿用已驗證的 PoC 程式碼，不可任意丟棄或重新發明已通過測試的模組。

## 34.1 開發原則

1. 必須建立實際可執行的網站及後端服務，不只產生靜態 UI。
2. 前端、後端、資料庫及合約必須按需求整合。
3. 重要功能必須有測試及可重現證據。
4. 不可使用假資料冒充真實 ME ID。
5. 不可使用本地 EVM 測試冒充 ME Network 交易。
6. 不可使用假 Transaction Hash 或假合約地址。
7. 不可將測試網交易宣稱為主網交易。
8. 未完成的功能必須標示 BLOCKED 或 NOT IMPLEMENTED。
9. 不可讓前端直接決定抽籤結果、排隊序號、付款成功或票券核銷。
10. 不可把私鑰、助記詞、HMAC Secret 或 Attester Secret 提交到 Git。
11. 每個 Phase 完成後必須執行測試。
12. 避免為了增加技術數量而犧牲核心流程可靠性。

## 34.2 開發前工作

1. 完整閱讀本 PRD v2.0。
2. 完整閱讀 `ME_TECH_VERIFICATION_REPORT.md`。
3. 檢查現有 Repository、PoC、合約、測試及部署腳本。
4. 核對 SDK Git Commit。
5. 核對 Hub Network ID 與 EVM Chain ID。
6. 確認 Testnet RPC 及 Explorer 是否仍有效。
7. 檢查 `.env`、`.gitignore` 及密鑰安全。
8. 產出現有程式碼與 PRD 功能的 Mapping 表。
9. 列出已完成、需整合、需修改及未完成項目。
10. 不要在沒有檢查既有程式碼前重寫 PoC。

## 34.3 技術驗證阻擋項目

目前 Gate C 被 Testnet Gas 阻擋。Agent 必須：

- 不可自行使用主網資產。
- 不可要求使用者在聊天室貼出私鑰或助記詞。
- 待團隊透過官方管道取得 Testnet MEC。
- 使用專用測試錢包。
- 透過本機 `.env` 或安全密鑰管理服務設定部署私鑰。
- 執行 `npm.cmd run deploy:testnet`（或專案內對應腳本）。
- 保存真實部署及寫入交易證據。

## 34.4 開發順序

1. 整合現有專案與 PoC。
2. 建立正式資料庫及 API。
3. 建立錢包登入及 ME ID Adapter。
4. 建立 Attester Service。
5. 整合 Proof Registry 合約。
6. 建立活動及主辦方管理。
7. 整合 FastPass。
8. 整合 LuckyDraw 與第三方驗證 CLI。
9. 整合 Hybrid。
10. 整合 Mock Payment、候補及票券。
11. 整合 QR Code 與官方轉讓。
12. 完成真實 Testnet 部署及寫入交易。
13. 完成 UI、整合及端對端測試。
14. 完成排隊離開／失聯、主動取消、座位分區及限時保留流程。

## 34.5 每個功能的完成標準

每個功能必須提交：

- 實作檔案路徑。
- API 或合約介面。
- 測試命令。
- 測試結果。
- 成功及失敗案例。
- 目前限制。
- 是否依賴外部官方服務。

## 34.6 最終交付成果

1. 完整前端原始碼。
2. 完整後端原始碼。
3. 資料庫 Schema 與 Migration。
4. API 文件。
5. ME ID Adapter 與 Attester Service。
6. Solidity 合約原始碼。
7. 合約部署腳本。
8. 抽籤引擎及第三方驗證 CLI。
9. FastPass／Hybrid 分配引擎。
10. Mock Payment、票券、QR Code 模組。
11. 自動化測試。
12. Demo 活動資料。
13. README.md。
14. 系統架構圖。
15. 真實鏈上交易證據（完成部署後）。
16. 已完成、Blocked、未完成及未測試清單。

## 34.7 最終成功標準

### 完整售票流程

```text
使用者登入
  → 錢包簽章驗證
  → ME ID 查詢
  → 活動專屬資格驗證
  → 瀏覽演唱會
  → 選擇 FastPass / Hybrid / LuckyDraw
  → 票券分配
  → Mock Payment
  → 取得電子票券
  → QR Code 驗證
  → 入場核銷
```

### 完整抽籤流程

```text
建立活動
  → 公布 Seed Commitment
  → 使用者報名
  → 鎖定參與者名單
  → 建立 Participant Merkle Root
  → 固定並驗證外部 Beacon Round
  → Reveal Seed
  → 執行固定版本抽籤演算法
  → 產生 Winners / Waitlist
  → 建立 Result Merkle Root
  → 寫入 ME Network
  → 公布驗證 Bundle
  → 第三方獨立重算
```

### 核心產品目標

讓評審及使用者能夠理解並驗證：

- 參與者是否符合活動資格。
- FastPass 如何決定有效請求順序。
- 抽籤是否使用事先承諾的隨機輸入。
- 中籤及候補結果能否被第三方重算。
- 票券是否有效、是否已核銷或轉讓。
- 重要結果是否真的記錄在 ME Network。

**FairDrop 不只是售票網站，而是讓活動票券分配過程更公平、透明且可驗證的系統。**

---

# 附錄 A：狀態機與核心資料格式

## A.1 活動狀態

```text
DRAFT
  → PUBLISHED
  → UPCOMING
  → REGISTRATION_OPEN / SALES_OPEN
  → REGISTRATION_CLOSED
  → DRAWING（抽籤活動）
  → RESULT_PUBLISHED
  → PAYMENT_OPEN
  → SOLD_OUT / COMPLETED

例外：CANCELLED
```

## A.2 訂單狀態

```text
CREATED → PENDING → SUCCESS
                   ↘ FAILED
                   ↘ EXPIRED
                   ↘ CANCELLED
SUCCESS → REFUNDED（僅模擬退款）
```

## A.3 票券狀態

```text
ISSUED → VALID → USED
           ↘ TRANSFERRED（原票券失效並產生新持有人版本）
           ↘ REVOKED
           ↘ EXPIRED
```

## A.4 抽籤狀態

```text
CREATED
  → COMMIT_PUBLISHED
  → REGISTRATION_OPEN
  → PARTICIPANTS_LOCKED
  → BEACON_FIXED
  → REVEAL_PENDING
  → RANDOMNESS_VERIFIED
  → COMPLETED

例外：
CANCELLED_MISSING_REVEAL
CANCELLED_INVALID_REVEAL
CANCELLED_INVALID_BEACON
CANCELLED_INVALID_PARTICIPANT_ROOT
```

## A.5 Attestation 概念格式

以下為概念資料格式，正式欄位及簽章編碼以實際合約實作為準：

```json
{
  "eventId": "event-001",
  "participantNullifier": "0x...",
  "subjectAddress": "0x...",
  "chainId": 400,
  "verifyingContract": "0x...",
  "purpose": "EVENT_REGISTRATION",
  "issuedAt": 0,
  "expiresAt": 0,
  "nonce": "0x...",
  "schemaVersion": "1",
  "signature": "0x..."
}
```

## A.6 抽籤公開驗證 Bundle 概念格式

```json
{
  "eventId": "concert-001",
  "algorithmVersion": "fairdrop-lottery-v1.0.0",
  "participantsCount": 500,
  "winnerCount": 100,
  "waitlistCount": 50,
  "participantMerkleRoot": "0x...",
  "seedCommitment": "0x...",
  "revealedSeed": "0x...",
  "beacon": {
    "name": "drand",
    "round": 0,
    "randomness": "0x...",
    "proof": "..."
  },
  "resultMerkleRoot": "0x...",
  "contractAddress": "0x...",
  "transactionHash": "0x..."
}
```

只有在資料真實取得且鏈上交易已確認時，才填入實際 `contractAddress` 與 `transactionHash`。不得使用範例值冒充正式證據。

---

# 附錄 B：技術驗證報告對照表

| 技術驗證報告項目 | 報告結果 | 本 PRD 對應章節 | 尚待完成事項 |
|---|---|---|---|
| SDK npm 安裝 | FAIL（無公開版本） | §17、§25 | 固定 Git Commit、記錄建置 |
| SDK GitHub 建置 | PASS | §17、§25 | 正式專案整合及版本管理 |
| Hub Testnet | PASS | §17 | 變更端點前重新確認 |
| EVM Testnet RPC 讀取 | PASS | §17 | 取得 HTTPS RPC 或持續後端代理 |
| ETH-derived Wallet | PASS | §17 | 使用專用測試錢包 |
| ME ID 主／子帳戶歸一化 | PASS（三組樣本） | §10 | 官方書面確認及整合測試 |
| Solidity 編譯 | PASS | §24 | 真實 Testnet 部署 |
| 本地合約狀態測試 | PASS | §24 | 部署後 Testnet 整合測試 |
| Testnet Gas 預估 | PASS | §24、§31 | 取得測試代幣後部署 |
| 真實部署交易 | BLOCKED | §17、§24、§32 | 取得 Testnet MEC |
| Commit-Reveal / Merkle | PASS | §9、§11 | 外部 Beacon 真實 Proof 驗證及上鏈整合 |
| 第三方 CLI | PASS | §9、§11、§30 | 整合公開網頁及下載 Bundle |
| FastPass 併發 | PASS（120 requests / 10 tickets） | §7、§12 | 正式資料庫併發／負載測試 |
| Hybrid 雙池 | PASS | §8 | 正式資料庫及完整 UI 整合 |
| Mock Payment | PASS | §14 | 整合正式訂單資料庫 |
| QR 原子核銷 | PASS（10 個併發掃描器） | §15 | 現場網路及多驗票端整合測試 |
| Ticket721 本地測試 | PASS | §16、§24 | Testnet 部署及真實轉讓交易 |

---

# 附錄 C：官方待確認事項

以下問題應整理後寄給 Meta Earth 官方技術支援。技術驗證報告指出相關信件草稿已建立但尚未寄出。

1. 是否有正式發布的 `meta-earth-js-sdk` npm 版本？若沒有，官方建議使用哪個 Git Commit／Release 作為穩定依賴？
2. 是否有正式 HTTPS EVM Testnet RPC？目前測試觀察到的 HTTP RPC 是否為官方建議端點？
3. 是否有 Testnet MEC Faucet？若沒有，Hackathon 團隊應如何申請測試代幣？
4. 第三方 DApp 是否有正式 ME ID 登入、授權及使用者同意流程？
5. 是否能正式查詢 DID 狀態、KYC Level、主／子帳戶綁定關係？欄位與狀態碼的正式定義為何？
6. 是否提供 Solidity 可直接讀取 ME ID 的預編譯合約或官方驗證接口？
7. 官方是否提供 VRF、Randomness Oracle 或推薦的鏈上隨機數整合方式？
8. 是否有正式 ERC-721／MRC721 範例、部署流程及 NFT 票券建議標準？
9. EVM Testnet 的 Chain ID、RPC、Explorer、Gas Token 及合約部署限制是否有正式文件？
10. Meta Earth 是否提供官方測試環境支援或技術窗口協助 Hackathon 團隊部署合約？

---

**文件結束｜FairDrop PRD v2.1**
