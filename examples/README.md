# 練習範例

這裡放可獨立編譯、測試的學習範例，不會納入 Bili23 的 Python 引擎或 nsh 的啟動與打包流程。

- [Rust：單檔下載與斷點續傳](rust-transfer/README.md)。用 `enum`、`Result` 和串流 I/O 實作一個傳輸模組，測試使用本機模擬伺服器。

從倉庫根目錄執行：

```sh
cargo test --locked --manifest-path examples/rust-transfer/Cargo.toml
```
