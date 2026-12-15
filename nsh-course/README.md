# Bili23 課程下載器 · macOS 驗收

這個分支以 Native Shell（nsh／TSX）重做課程下載介面：貼連結、勾選單節、下載合併 MP4，可選擇附帶 SRT 字幕。下載、登入、續傳與 FFmpeg 沿用原本的 Python／Qt 引擎，不另做一套下載器。

**日常只開一個視窗。** 啟動器用 uv 同步 Python 環境，再啟動不顯示主視窗的 Python／Qt 引擎及 nsh 原生介面。兩者使用一次性權杖，不會更改原版 MCP 開關或權杖。關閉 nsh 或按 Ctrl-C，啟動器會請引擎正常停止並儲存佇列；下載不會在關窗後繼續跑。

## 1. 安裝與首次設定

需要 macOS 14+、Xcode Command Line Tools、[uv](https://docs.astral.sh/uv/getting-started/installation/)、FFmpeg 和 [NSH v0.9.0](https://github.com/longbridge/nsh/releases/tag/v0.9.0)。使用 Homebrew／mise 時：

```sh
brew install uv ffmpeg
mise use -g github:longbridge/nsh@0.9.0
nsh --version
```

若 `xcode-select -p` 找不到 Command Line Tools，再執行 `xcode-select --install`。已有這個分支的 checkout 不用再 clone，更新後直接從根目錄開始。

```sh
git clone --branch feat/nsh-course-desktop https://github.com/braver-braver/Bili23-Downloader.git Bili23-course
cd Bili23-course
./scripts/bili23-course --setup
```

首次使用，在舊版畫面接受條款，確認下載目錄可寫入、同名檔案使用「自動重新命名」；課程需要登入時也在這裡登入。完成後**結束**設定程式，不要只縮到系統匣。本分支沿用 Bili23 原有設定和任務紀錄，所以不要同時開兩個引擎，也不要刪除既有設定。

uv 會選擇 Python 3.12，在專案內維護 `.venv` 並以 `uv.lock` 同步。不需手動啟動 venv 或用 pip 安裝；`requirements.txt` 保留給原版流程。

## 2. 日常啟動

```sh
./scripts/bili23-course
```

等待 nsh 視窗出現即可，不用另外開原版、不用啟用 MCP 設定，也不用複製權杖。引擎只在本機 `127.0.0.1:23330` 監聽。連接埠被占用時會提示，不會接管或終止已存在的服務。要修改設定或更新登入，請先結束 nsh，再跑 `--setup`。

## 3. 點一輪這些操作

| 步驟 | 預期結果 |
| --- | --- |
| 完成設定後用一條指令啟動 | 只看到 nsh 課程視窗，自動出現「本機引擎已連線」，不用貼權杖。 |
| 貼上可下載的多集課程或有 `?p=2` 的分 P 連結 | 解析後列出各節，連結直接指向的節會預先勾選；改連結會清空舊選集。 |
| 只勾一節、開啟 SRT、加入佇列 | 顯示新任務與進度；完成後在「詳情」看到路徑。確認 MP4 可播放、音畫齊全，檔名是該節標題（字元正規化、同名自動改名沿用引擎設定）。有可用字幕時產生 SRT，沒有字幕時不憑空產生檔案。 |
| 用可重複取得的另一節測試暫停／繼續 | 下載進行中可暫停，已暫停能繼續。取消會先詢問，確認後才由引擎移除任務和部分檔案。 |
| 關閉 nsh，再以同一條指令啟動 | 舊程序正常結束，連接埠能再使用。重新啟動能讀取既有佇列和歷史，不會重複建任務。 |

最多顯示 500 節（若連結目標在範圍外，另列該節）；每次最多入列 200 節。已下載或仍需單獨解析的項目不會送出。若送出逾時，先看佇列，不要立刻再送。課程實際可下載的畫質、字幕與可用性取決於 B 站及你的權限。

### 打包範圍

目前整合的是**單一啟動入口**，不是獨立安裝包。只執行 `nsh package` 仍只會產生介面。要發佈單一安裝包，下一步是把現有引擎封裝成隨 .app 交付的程式，再讓桌面宿主啟停它。引擎依然使用 Qt 事件迴圈與任務服務，日常不顯示舊視窗。

### 開發驗證

```sh
# 專案根目錄
uv lock --check
uv run --locked --python 3.12 --extra dev pytest
uv run --locked --python 3.12 --extra dev ruff check src test scripts/course_desktop.py nsh-course/fixture_mcp.py

# nsh-course 目錄，測試會暫用 23330；請先結束其他 Bili23
nsh check .
nsh build .
bash test.sh
```

NSH 測試使用合成課程，另驗證啟動後能自動連線。Python 測試涵蓋本機引擎啟停、MCP 驗證、過期選集和檔名規則。macOS AppKit 視窗與真實 B 站登入、下載和 QuickTime 播放仍需實機驗收。

## Rust 練習

獨立的下載練習放在 [examples/](../examples/README.md)，不需要啟動 Bili23 或 nsh。
