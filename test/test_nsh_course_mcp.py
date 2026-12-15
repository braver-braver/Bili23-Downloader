"""Contract for the native companion; no Bilibili traffic or real downloads."""

from types import SimpleNamespace

from util.download.task.info import TaskInfo
from util.download.task.manager import TaskManager
from util.mcp.tools import download, parse
from util.parse.episode.tree import Attribute, TreeItem


def course_item(cid, title):
    item = TreeItem({"cid": cid, "bvid": "BV1Test00001", "episode_id": "same-bv", "title": title})
    item.attribute = Attribute.VIDEO_BIT | Attribute.PART_BIT
    return item


def test_revision_is_ordered_and_distinguishes_parts():
    first, second = course_item(10, "第一節"), course_item(11, "第二節")
    revision = parse.parse_revision([first, second])
    assert len(revision) == 64
    assert revision != parse.parse_revision([second, first])
    assert revision != parse.parse_revision([first, course_item(12, "第二節")])
    first.downloaded = True
    assert revision == parse.parse_revision([first, second])


def test_revision_binds_position_to_selected_part(monkeypatch):
    rows = [course_item(10, "第一節"), course_item(11, "第二節")]
    ui = SimpleNamespace(parse_list=SimpleNamespace(get_all_items=lambda: rows))
    monkeypatch.setattr(download, "get_parse_interface", lambda: ui)

    revision = parse.parse_revision(rows)
    found, ids, _, _ = download._collect_episode_info(["2"], revision)
    assert ids == ["2"]
    assert found[0]["cid"] == 11

    rows.reverse()
    assert download._collect_episode_info(["2"], revision)[0] is None
    assert not download._current_parse_matches(revision)
    assert download._collect_episode_info(["2"])[0][0]["cid"] == 10


def test_course_preset_cannot_submit_without_revision():
    result = download.tool_create_download({"episode_ids": ["1"], "course_preset": True})
    assert result["isError"]
    assert "requires parse_revision" in result["content"][0]["text"]


def test_wrong_revision_returns_error_instead_of_creating_task(monkeypatch):
    rows = [course_item(10, "第一節")]
    ui = SimpleNamespace(parse_list=SimpleNamespace(get_all_items=lambda: rows))
    monkeypatch.setattr(download, "get_parse_interface", lambda: ui)
    monkeypatch.setattr(download, "call_in_main_thread", lambda fn, *a, timeout: fn(*a))

    result = download.tool_create_download({
        "episode_ids": ["1"], "course_preset": True, "parse_revision": "0" * 64,
    })
    assert result["isError"]
    assert result["content"][0]["text"] == download.STALE_PARSE


def test_course_title_is_frozen_into_task_filename():
    task = TaskInfo()
    task.Episode.attribute = Attribute.VIDEO_BIT | Attribute.NORMAL_BIT
    task.Episode.leaf_title = "第 01 課・設備入門"
    TaskManager._TaskManager__freeze_naming_rule(None, task, {"course_preset": True})
    TaskManager._TaskManager__update_file_name_info(None, task)
    assert task.Naming.rule == "{leaf_title}"
    assert task.Naming.rule_id is None
    assert task.File.name == "第 01 課・設備入門"


def test_real_http_endpoint_accepts_companion_request(monkeypatch):
    from http.client import HTTPConnection
    import json
    from threading import Thread

    from util.mcp import server
    from util.mcp.protocol import Dispatcher
    from util.mcp.tools import ToolRegistry, text_result

    # Use the real HTTP handler, authentication, and dispatcher. The tool
    # itself is read-only and synthetic, so this test doesn't touch Qt UI.
    fixture_token = "test-only-companion-token"
    monkeypatch.setattr(server, "config", SimpleNamespace(
        mcp_token="mcp_token", get=lambda key: fixture_token,
    ))
    registry = ToolRegistry()
    registry.register(
        name="get_login_status", title="Login", description="Synthetic status",
        input_schema={"type": "object"}, handler=lambda args: text_result("", {"logged_in": True}),
    )
    with server.MCPHTTPServer(("127.0.0.1", 0), server.MCPRequestHandler, Dispatcher(registry)) as httpd:
        thread = Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        conn = HTTPConnection("127.0.0.1", httpd.server_port, timeout=3)
        try:
            body = json.dumps({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": {"name": "get_login_status", "arguments": {}},
            })
            conn.request("POST", "/mcp", body, {"Content-Type": "application/json"})
            denied = conn.getresponse()
            assert denied.status == 401
            denied.read()
            conn.close()

            conn.request("POST", "/mcp", body, {
                "Content-Type": "application/json", "Accept": "application/json",
                "Authorization": f"Bearer {fixture_token}",
            })
            accepted = conn.getresponse()
            assert accepted.status == 200
            assert json.load(accepted)["result"]["structuredContent"] == {"logged_in": True}
        finally:
            conn.close()
            httpd.shutdown()
            thread.join()
