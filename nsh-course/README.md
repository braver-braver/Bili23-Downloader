# Bili23 課程下載器 · macOS 驗收

這個分支以 Native Shell（nsh／TSX）重做課程下載介面：貼連結、勾選單節、下載合併 MP4，可選擇附帶 SRT 字幕。下載、登入、續傳與 FFmpeg 沿用原本的 Python／Qt 引擎，不另做一套下載器。

**本版是新 UI 搭配原引擎，不是獨立的無視窗下載程式。** 請保持本分支啟動的舊版 Bili23 視窗開啟或最小化。獨立的 nsh .app 也仍需要它；不要在兩個介面同時解析不同連結。只下載你有權保存的課程。

## 1. 取得分支、啟動引擎

需要 macOS 14+、Xcode Command Line Tools（`xcode-select -p` 找不到時才執行 `xcode-select --install`）、Python 3.11+、FFmpeg 與 [NSH v0.9.0](https://github.com/longbridge/nsh/releases/tag/v0.9.0)。Mac 使用 mise 時可用：

```sh
mise use -g github:longbridge/nsh@0.9.0
nsh --version
ffmpeg -version
```

若沒有 FFmpeg，可用 `brew install ffmpeg`。也可以從 NSH Release 下載對應架構的版本。

用一個新目錄驗收，避免動到原本的 checkout：

```sh
git clone --branch feat/nsh-course-desktop https://github.com/braver-braver/Bili23-Downloader.git Bili23-course
cd Bili23-course
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python src/main.py
```

先退出先前開著的原版 Bili23，避免單一實例機制把新程式導回舊版。這份原始碼和已安裝的舊版可能共用 Bili23 設定、登入資料與任務紀錄；建議先等原版任務完成，再選一個空的驗收下載資料夾。不要刪除現有的設定、檔案或歷史。

在舊介面設定：

1. 選好下載目錄，確認同名檔案處理是「自動重新命名」，避免覆蓋以前的檔案。若未打包的引擎找不到內建 FFmpeg，將「FFmpeg 來源」設為「系統」；也可指定 `command -v ffmpeg` 顯示的路徑。設定說明要求重啟時，在原終端重跑上面的啟動命令。
2. 「設定 → 進階 → MCP 伺服器」啟用服務，保持連接埠 `23330`，複製存取權杖。若內容需要登入，在舊版完成 B 站登入。權杖只貼到 nsh 視窗，不放在命令列、截圖或錯誤回報裡。
3. 將舊視窗最小化；不要結束程序。

## 2. 啟動 nsh 原生視窗

另開一個終端，從同一份 checkout 執行：

```sh
cd Bili23-course/nsh-course
nsh run . --target macos
```

將 MCP 權杖貼進遮蔽輸入框並連線。nsh 只透過 `POST http://127.0.0.1:23330/mcp` 通訊；不儲存權杖。若顯示「引擎版本不支援安全選集」，請確認舊介面是從這個分支的 `src/main.py` 啟動，而不是 Applications 裡的舊版。

## 3. 點一輪這些操作

| 步驟 | 預期結果 |
| --- | --- |
| 先輸入錯誤權杖，再用正確權杖重連 | 錯誤權杖被拒；正確權杖才顯示選集畫面。 |
| 貼上可下載的多集課程或有 `?p=2` 的分 P 連結 | 解析後列出各節，連結直接指向的節會預先勾選；改連結會清空舊選集。 |
| 只勾一節、開啟 SRT、加入佇列 | 顯示新任務與進度；完成後在「詳情」看到路徑。確認 MP4 可播放、音畫齊全，檔名是該節標題（字元正規化、同名自動改名沿用引擎設定）。有可用字幕時產生 SRT，沒有字幕時不憑空產生檔案。 |
| 用可重複取得的另一節測試暫停／繼續 | 下載進行中可暫停，已暫停能繼續。取消會先詢問，確認後才由引擎移除任務和部分檔案。 |
| 關閉 nsh，再開啟並重新連線 | 不會再送一次任務；佇列和歷史仍來自舊版引擎。 |
| 在 nsh 解析後，用舊介面解析另一門課，再回 nsh 送出舊選集 | 應拒絕過期選集，不會下載新清單裡同一位置的影片。 |

最多顯示 500 節（若連結目標在範圍外，另列該節）；每次最多入列 200 節。已下載或仍需單獨解析的項目不會送出。若送出逾時，先看佇列，不要立刻再送。課程實際可下載的畫質、字幕與可用性取決於 B 站及你的權限。

### 可選：在 Mac 打包 .app

```sh
nsh package . --target macos --out dist
find dist -maxdepth 3 -name '*.app' -print
```

開啟上一步找到的 .app，再重做連線與一節下載。這是本機 ad hoc 簽署，不是已公證的對外發行包；也不包含原 Python 引擎。

### 開發驗證

```sh
# 專案根目錄，先安裝 requirements.txt 與 pytest、ruff
.venv/bin/python -m pytest test/test_nsh_course_mcp.py
.venv/bin/ruff check src test nsh-course/fixture_mcp.py

# nsh-course 目錄，fixture 會暫用 23330；請先關閉本機 Bili23 MCP
nsh check .
nsh build .
bash test.sh
```

NSH 測試使用合成課程和本機假引擎；Python 測試涵蓋真實 MCP HTTP 驗證、過期選集與檔名規則。這些不取代 macOS AppKit 實機、真實 B 站登入、下載及 QuickTime 播放驗收。
