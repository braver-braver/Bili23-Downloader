"""Own the lifetime of the NSH window and its private Bili23 engine."""

from http.client import HTTPConnection, HTTPException
from pathlib import Path
import json
import os
import secrets
import signal
import socket
import subprocess
import sys
import time


ROOT = Path(__file__).resolve().parents[1]
TOKEN_ENV = "BILI23_COURSE_SESSION_TOKEN"
ADDRESS = "127.0.0.1"
PORT = 23330


def ready(token):
    connection = HTTPConnection(ADDRESS, PORT, timeout=0.5)
    try:
        connection.request("POST", "/mcp", b'{"jsonrpc":"2.0","id":1,"method":"ping"}', {
            "Authorization": f"Bearer {token}", "Content-Type": "application/json",
        })
        response = connection.getresponse()
        if response.status != 200:
            return False
        data = json.loads(response.read(4096))
        return data.get("jsonrpc") == "2.0" and data.get("id") == 1 and data.get("result") == {}
    except (OSError, HTTPException, ValueError):
        return False
    finally:
        connection.close()


def port_is_busy():
    try:
        with socket.create_connection((ADDRESS, PORT), timeout=0.3):
            return True
    except ConnectionRefusedError:
        return False


def stop(child, *, timeout, signum=signal.SIGTERM):
    if child is None or child.poll() is not None:
        return
    child.send_signal(signum)
    try:
        child.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        print("程序未在期限內結束，只停止這次啟動的程序群組。", file=sys.stderr)
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            return
        child.wait()


def main():
    if sys.platform not in ("darwin", "linux"):
        print("這個入口目前只支援 macOS 與 Linux。", file=sys.stderr)
        return 2

    setup = sys.argv[1:] == ["--setup"]
    env = os.environ.copy()
    env.pop(TOKEN_ENV, None)
    app = [sys.executable, str(ROOT / "src/main.py")]
    if setup:
        os.execve(sys.executable, app, env)

    if port_is_busy():
        print(f"本機連接埠 {PORT} 已在使用。請先正常結束其他 Bili23／課程下載器，再重試。", file=sys.stderr)
        return 1

    token = secrets.token_urlsafe(32)
    env[TOKEN_ENV] = token
    engine = ui = None

    def interrupted(_signum, _frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupted)
    try:
        engine = subprocess.Popen([*app, "--course-engine"], cwd=ROOT, env=env, start_new_session=True)
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if engine.poll() is not None:
                raise RuntimeError("引擎未啟動。請先完整結束已開啟的 Bili23；首次使用請執行 ./scripts/bili23-course --setup。")
            if ready(token):
                break
            time.sleep(0.2)
        else:
            raise RuntimeError("等不到本機引擎。請看上方日誌；沒有啟動或接管其他引擎。")

        target = "macos" if sys.platform == "darwin" else "linux"
        ui = subprocess.Popen(["nsh", "run", str(ROOT / "nsh-course"), "--target", target], cwd=ROOT, env=env, start_new_session=True)
        while ui.poll() is None:
            if engine.poll() is not None:
                raise RuntimeError("本次啟動的引擎已退出。")
            time.sleep(0.25)
        return ui.returncode
    except KeyboardInterrupt:
        return 130
    except (OSError, RuntimeError) as error:
        print(f"Bili23 課程下載器：{error}", file=sys.stderr)
        return 1
    finally:
        # Flush downloads and the task DB through MainWindow.request_exit.
        stop(ui, timeout=5, signum=signal.SIGINT)
        stop(engine, timeout=25)


if __name__ == "__main__":
    sys.exit(main())
