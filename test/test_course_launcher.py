"""Exercise the real background engine behind the single launcher, with a fake NSH host."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest


def test_explicit_capabilities_allow_one_normal_desktop_window():
    # NSH's headless UI tests can render even when a real desktop would
    # reject <Window>. Keep the shipped manifest's explicit grant covered.
    manifest = Path(__file__).resolve().parents[1] / "nsh-course/nsh.json"
    caps = json.loads(manifest.read_text(encoding="utf-8"))["capabilities"]
    assert caps["windows"] == {"kinds": ["normal"], "levels": ["normal"], "max": 1}


@pytest.mark.skipif(sys.platform != "linux" or not shutil.which("ffmpeg"), reason="requires Linux/offscreen Qt and FFmpeg")
def test_course_launcher_owns_engine_and_closes_it(tmp_path):
    root = Path(__file__).resolve().parents[1]
    home = tmp_path / "home"
    home.mkdir()
    downloads = home / "Downloads"
    downloads.mkdir()
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    result = tmp_path / "host-result"

    # Observe only whether the generated session credential worked. Do not
    # persist the credential, emit it in logs, or pass it in arguments.
    fake_host = bin_dir / "nsh"
    fake_host.write_text(f"""#!{sys.executable}
import http.client
import json
import os
from pathlib import Path
import sys
assert sys.argv[1] == "run"
assert sys.argv[-2:] == ["--target", "linux"]
conn = http.client.HTTPConnection("127.0.0.1", 23330, timeout=3)
conn.request("POST", "/mcp", '{{"jsonrpc":"2.0","id":12,"method":"tools/call","params":{{"name":"get_login_status","arguments":{{}}}}}}', {{
    "Authorization": "Bearer " + os.environ["BILI23_COURSE_SESSION_TOKEN"],
    "Content-Type": "application/json",
}})
response = conn.getresponse()
assert response.status == 200
assert json.load(response)["result"]["structuredContent"]["logged_in"] is False
Path({str(result)!r}).write_text("connected")
""", encoding="utf-8")
    fake_host.chmod(0o755)

    env = os.environ.copy()
    env.update({
        "HOME": str(home), "XDG_DATA_HOME": str(home / "data"), "XDG_CONFIG_HOME": str(home / "config"),
        "XDG_CACHE_HOME": str(home / "cache"), "XDG_RUNTIME_DIR": str(tmp_path / "runtime"),
        "PATH": f"{bin_dir}{os.pathsep}{env['PATH']}", "QT_QPA_PLATFORM": "offscreen",
        "PYTHONPATH": str(root / "src"),
    })
    Path(env["XDG_RUNTIME_DIR"]).mkdir(mode=0o700)
    setup = subprocess.run([sys.executable, "-c", (
        "from util.common.config import config;"
        "config.set(config.accepted_terms, True);"
        f"config.set(config.download_path, {str(downloads)!r})"
    )], cwd=root, env=env, capture_output=True, text=True, timeout=15)
    assert setup.returncode == 0, setup.stdout + setup.stderr

    launched = subprocess.run([sys.executable, str(root / "scripts/course_desktop.py")],
                              cwd=root, env=env, capture_output=True, text=True, timeout=45)
    assert launched.returncode == 0, launched.stdout + launched.stderr
    assert result.read_text() == "connected"

    # The managed mode did not persist a token or turn on MCP for the legacy app.
    assert all('"mcp_enabled": true' not in p.read_text() for p in home.rglob("config.json"))
    assert all('"mcp_token":' not in p.read_text() or '"mcp_token": ""' in p.read_text() for p in home.rglob("config.json"))
    import socket
    with pytest.raises(ConnectionRefusedError):
        socket.create_connection(("127.0.0.1", 23330), 0.3)
