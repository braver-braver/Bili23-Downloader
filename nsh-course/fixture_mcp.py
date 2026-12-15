"""Synthetic loopback server for the NSH UI tests. Never downloads anything."""

from http.server import BaseHTTPRequestHandler, HTTPServer
import json

REVISION = "a" * 64


class Fixture(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/mcp" or self.headers.get("Authorization") != "Bearer fixture-token":
            self.send_error(401)
            return
        req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        params = req["params"]
        args = params["arguments"]
        tool = params["name"]
        if tool == "get_login_status":
            data = {"logged_in": True}
        elif tool == "parse_url":
            data = {
                "total": 3,
                "parse_revision": REVISION,
                "link_target_episode_id": "2",
                "media_info_available": True,
                "episodes": [
                    {"episode_id": "1", "title": "設備入門", "number": "P1", "duration": 23},
                    {"episode_id": "2", "title": "鍵合與檢測", "number": "P2", "duration": 42},
                    {"episode_id": "3", "title": "已下載的課", "number": "P3", "duration": 10, "already_downloaded": True},
                ],
            }
        elif tool == "create_download":
            expected = {
                "episode_ids": ["2"], "parse_revision": REVISION, "course_preset": True,
                "redownload": False, "options": {
                    "media": "video+audio", "container": "mp4", "subtitle": True, "subtitle_format": "srt",
                    "embed_subtitle": False, "danmaku": False, "embed_danmaku": False, "cover": False,
                    "attach_cover": False, "metadata": False, "chapter": False,
                },
            }
            if args != expected:
                self.send_error(422)
                return
            data = {"created": 1}
        elif tool == "list_tasks":
            data = {"total": 1, "tasks": [{"task_id": "fixture-task", "title": "既有課程", "status": "paused", "progress": 36}]}
        elif tool == "resume_task" and args == {"task_id": "fixture-task"}:
            data = {"action": "resume"}
        elif tool == "get_task_status" and args == {"task_id": "fixture-task"}:
            data = {"task_id": "fixture-task", "file_path": "/fixture/既有課程.mp4"}
        else:
            self.send_error(404)
            return
        out = json.dumps({"jsonrpc": "2.0", "id": req["id"], "result": {"structuredContent": data}}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)


if __name__ == "__main__":
    with HTTPServer(("127.0.0.1", 23330), Fixture) as server:
        print("Ready", flush=True)
        server.serve_forever()
