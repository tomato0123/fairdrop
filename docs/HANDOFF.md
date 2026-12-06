# HANDOFF：給接手的 agent

> 2026-12-06 快照。分支 `feat/pdf-mechanisms`，尚未開 PR，尚未合併到 `master`。
> 目標：把 FairDrop 補上最初設計（`FairDrop.pdf`）的機制，並完成文件、E2E、簡報，今天內交件。

## 這個快照的狀態

- 根目錄 `npm run typecheck`、`npm run typecheck --prefix apps/web`：**無錯誤**。
- `npx vitest run`：20 個測試檔通過、1 個略過；69 項通過、3 項略過（略過的是需要 PostgreSQL 的測試）。
- 這是**進行中**的快照：後端與前端的 agent 在推送當下仍在修改檔案，所以有些畫面與端點可能還沒收尾。接手後請先重跑上面三個指令。

## 已完成

| 項目 | 位置 |
| --- | --- |
| 押金託管合約（押金、保證金、逾時取消、未出席沒收），14 個測試 | `contracts/FairDropEscrow.sol`、`contracts/test/escrow.v1.test.ts` |
| 部署腳本（缺私鑰時拒絕執行，不會寫假證據） | `scripts/deploy-escrow.ts`、`npm run deploy:escrow` |
| 規格與共用型別 | `docs/SPEC_DEPOSIT_BOND.md`、`packages/shared/src/deposits.ts` |
| macOS / Linux 一鍵安裝（已在全新 clone 驗證） | `scripts/setup.sh` |
| 後端：購票資格檢查、押金帳本、保證金、未出席結算、限價轉讓、動態 QR、ME ID REST 查詢 | `apps/api/src/services/deposit*.ts`、`routes/deposits.ts`、`packages/me-sdk-adapter/src/rest-client.ts` |
| 前端重新設計與新頁面（押金時間軸、動態 QR、`/my/deposits`） | `apps/web/src/**` |
| 文件草稿 | `docs/作品說明書.md`、`docs/現實檢討.md` |

## 已知問題與要確認的事

1. **一人一次的漏洞**：原本的報名身分（`participantKey`）是用「每個錢包一個 userId」算的，同一個 ME ID 綁兩個錢包就能報名兩次。後端 agent 已開始改（`apps/api/src/services/participant-identity.ts`）。**請確認**：兩個錢包驗證成同一個 ME ID 後，抽籤報名、排隊、購票限購都只算一個人，且有測試。
2. **保證金與押金尚未接到鏈上**：`FairDropEscrow` 還沒部署（`.env` 沒有 `ME_TEST_DEPLOYER_PRIVATE_KEY`）。要部署時由使用者自己填 `.env`，不要把私鑰貼進對話、不要提交。後端的押金帳本目前是記憶體內的 Demo 模擬，畫面上有標示。
3. 作品說明書 §5.1、§5.2 還是占位文字，要用真實跑出的數字取代，不可編造。

## 還要做的事

1. **整合檢查**：確認後端新端點（見 `docs/SPEC_DEPOSIT_BOND.md` §7）與前端畫面接得起來；`/api/demo/time-travel` 只能在 demo 模式使用。
2. **Playwright E2E 與自動截圖**：從 demo 登入 → 抽籤報名（鎖押金）→ 主辦方鎖定名單與開獎 → 購票 → 動態 QR 核銷 → 快轉到活動後結算未出席。截圖存到 `docs/screenshots/`（沿用既有 6 個檔名，另加 `deposits.png`、`organizer-manage.png`）。前端已加了 `data-testid`，用 `grep -rho 'data-testid="[a-z0-9-]*"' apps/web/src` 查看。
3. **補文件**：用真實測試輸出填作品說明書 §5.1、§5.2；更新 `README.md`（`scripts/setup.sh`、新功能、`ME_ID_MODE=rest`、連到 SPEC／現實檢討／作品說明書，並註明 `docs/FairDrop_PRD_v2.1.md` 與實況不同）。
4. **簡報**：已建立 13 張，連結 https://claude.ai/artifact/N14ufShojjKD5wDNbjuhus 。還缺「實際畫面」兩張（`demo-1`、`demo-2`）與「測試證據」一張（`evidence`），要等截圖和測試數字。`deck.json` 的 `order` 已列好這三個 id。補完後匯出 PDF 給使用者。
5. **開 PR** 到 `master`（本 repo 為隊友的 `tomato0123/fairdrop`）。不要自行合併，除非使用者要求。

## 規則（使用者要求，請遵守）

- 不要提交私鑰、助記詞或 `.env`。
- 不編造任何數據；證據數字都要來自實際執行的腳本輸出。
- 不刪測試、不放寬斷言。
- 程式碼註解與 commit 訊息用英文；介面、文件、回覆用繁體中文。
- 每完成一個可運作的段落就 commit，訊息寫清楚做了什麼、怎麼驗證。

## 接手後進度（2026-12-06，分支 `claude/elegant-franklin-u58lkw`，基於 `24190c8`）

| 待辦 | 狀態 | 位置／證據 |
| --- | --- | --- |
| 已知問題 1：一個 ME ID 只算一個人 | ✅ 已確認並補測試；另修正「不要求 ME ID 的活動，先報名再驗證可再報一次」 | `apps/api/test/identity.one-person.test.ts`、`participant-identity.ts` |
| 1. 整合檢查 | ✅ 找到並修正 3 個問題：抽籤 Merkle root 順序不一致、有押金的抽籤沒有開獎期限、中籤者在網頁上沒有購票入口；`/api/demo/time-travel` 在非 demo 模式回 404（有測試） | `apps/api/test/deposits.flow.test.ts` |
| 2. Playwright E2E 與截圖 | ✅ 完整流程通過，8 張截圖已更新 | `e2e/demo-flow.spec.ts`、`docs/screenshots/` |
| 3. 文件 | ✅ 作品說明書 §5.1、§5.2 用實測輸出填寫；README 已更新 | `evidence/tests/20261206T135907Z.txt` |
| 4. 簡報 | ⚠️ 原簡報（上方連結）在接手帳號下讀不到，無法直接修改；改為另建一份只含這 3 張的補充簡報（id 沿用 `demo-1`、`demo-2`、`evidence`），並匯出 3 頁 PDF 給使用者，數字全部取自上面的證據檔。需要由原簡報的擁有者把這 3 張併入 | https://claude.ai/artifact/D8dstnGtM6VPt3gjegosgG |
| 5. 開 PR | 這個環境推不上 `tomato0123/fairdrop`（GitHub 回 403），commit 都在本機分支 | — |

已知問題 2（`FairDropEscrow` 尚未部署）維持原狀：需要使用者自己在 `.env` 填測試用私鑰後執行 `npm run deploy:escrow`。
