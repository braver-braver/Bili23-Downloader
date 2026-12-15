# Bili23 Rust 練習：下載一個檔案

這是可獨立執行的 Rust crate。它取出的對象是 Bili23 下載器最底層的「HTTP 回應 → 驗證 → 寫入檔案」：在原專案可對照 `src/util/download/downloader/downloader.py` 中的 `Range` 請求與 `Content-Range` 驗證。這份練習用**單連線、單檔**重做同一個邊界，不接 nsh，也不變更正在使用的 Python 引擎。

需要 Rust 1.89+ 與 Cargo。第一次編譯需要下載相依套件；測試的下載來源全部是本機環回位址，不需要 B 站帳號、影片或 FFmpeg。

```sh
cargo test --locked
cargo test --locked resumes_after_interruption_with_range_and_strong_etag -- --nocapture
```

要跑 CLI，可用一個你有權下載、會回傳 `Content-Length` 的 HTTP(S) 直連：

```sh
cargo run --locked -- 'https://你的主機/檔案直連' ./new-file.bin
```

錯誤中斷後，用**相同 URL 和輸出路徑**重跑；輸出會顯示已重用幾個 bytes。不是把 B 站網頁 URL 交給這個工具。它不解析網站、不注入帳號憑證、不跟隨轉址、不讀系統代理、也不做重試或音視訊合併。輸出位置須位於支援 hard link 的檔案系統（例如 Mac 的 APFS）；現有檔案不會被覆蓋。中斷留下 `new-file.bin.download/partial` 和可用的續傳資訊；鎖的檔案會保留以避免競爭。它們不是完成品。

## 先看這三個地方

1. **`Plan`：把分支寫成型別。** HTTP 驗證只會回傳 `Replace` 或 `Append`。只有能證明位元組接在同一個版本後面，才會有 `Append`；寫檔端用一次 `match` 把兩種情況拆開。
2. **`Option` 和 `Result`：沒有證據和出錯不是同一件事。** 缺少強 ETag 代表「不能續傳，改走整檔」。伺服器真的回了錯位的範圍，則是「拒絕這次回應」。前者用 `Option` 表達，後者回傳具名的 `TransferError`，不會混成 `false`。
3. **借用、RAII、I/O。** `Read::take` 暫時借用 HTTP 回應，`io::copy` 串流寫入，不必把整檔載入記憶體；檔案鎖由 `File` 持有，函式返回或遇到 `?` 提早離開都會釋放。只有驗證完成後才公布正式檔名。

## 跑一次續傳，再改壞一個條件

測試的本機伺服器承諾 10 bytes，第一次只送 `hello` 就斷線。重跑時，程式送 `Range: bytes=5-` 和 `If-Range: "v1"`。收到正確的 `206` 後才追加 `world`。把測試 fixture 的 `Content-Range` 起點從 `5` 改成 `4`，就會看到正向測試失敗；專案也有反向測試確認錯位回應不會污染暫存檔。

如果重跑拿到 `200`，那是整份新內容，不是剩餘的 bytes：程式會從頭保存，不會把舊檔接在新檔前面。強 ETag、If-Range 與位元組範圍的語義可查 [RFC 9110 §13.1.5](https://www.rfc-editor.org/rfc/rfc9110.html#section-13.1.5) 和 [§14.4](https://www.rfc-editor.org/rfc/rfc9110.html#section-14.4)。ETag 用來比對版本，不是檔案內容的加密雜湊。

## 怎麼接到真正的 nsh 版

下一步不是把整包 Python 逐行翻成 Rust。先讓現在的 Python downloader 或測試工具把一條公開的媒體直連交給這個 Rust 入口，對照同一份測試資料輸出的 bytes，再補齊既有的 CDN 切換、分段寫入、取消／進度及簽名刷新。等契約穩定後才換掉 Bili23 的傳輸段；登入、課程解析、排程和 FFmpeg 合併仍是獨立的換代決策。
