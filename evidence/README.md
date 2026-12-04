# 證據保存規範（Evidence Policy）

本目錄用於存放正式開發與後續測試網部署所產生的「只新增、不覆蓋（Append-Only）」實測證據。

- 既有 PoC 證據檔（位於 `poc/me-sdk-smoke-test/latest-evidence.json`、`poc/identity-query/latest-evidence.json`、`poc/evm-deploy-evidence.json`、`poc/lottery/sample-public-bundle.json`）已封存，**禁止覆寫**。
- 後續新增證據應依類型寫入對應子目錄並以 UTC 時間戳命名，例如：
  - `evidence/identity/<YYYYMMDDTHHMMSSZ>.json`
  - `evidence/deploy/<YYYYMMDDTHHMMSSZ>.json`
  - `evidence/lottery/<YYYYMMDDTHHMMSSZ>.json`
- 所有證據嚴禁包含私鑰、助記詞、HMAC Secret 或未遮罩之敏感個資。
