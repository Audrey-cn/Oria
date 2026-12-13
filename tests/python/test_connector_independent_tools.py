"""Offline connector acceptance using the same MCP SDK and schemas as the desktop."""

import gzip
import json
import os
import socket
import sys
import unittest
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp.server.mcpserver.exceptions import ToolError

sys.path.append(str(Path(__file__).resolve().parents[2] / "runtime/oria-engine"))
from oria_connectors import desktop, server, transport


class IndependentTools(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "WEBDAV_URL": "https://nas.example/notes",
                    "WEBDAV_USERNAME": "local-user",
                    "WEBDAV_PASSWORD": "private-pass",
                    "SIYUAN_URL": "http://127.0.0.1:6806",
                    "SIYUAN_TOKEN": "private-siyuan",
                    "REDDIT_ACCESS_TOKEN": "private-reddit",
                    "REDDIT_USERNAME": "app_owner",
                    "WEIBO_ACCESS_TOKEN": "private-weibo",
                    "YOUTUBE_API_KEY": "private-youtube",
                    "DISCORD_BOT_TOKEN": "private-discord",
                    "DINGTALK_USER_ACCESS_TOKEN": "private-dingtalk",
                    "WECOM_ACCESS_TOKEN": "private-wecom",
                    "M365_GRAPH_ACCESS_TOKEN": "private-m365",
                    "ONEDRIVE_GRAPH_ACCESS_TOKEN": "private-onedrive",
                },
            )
        )
        for name in ("socket.getaddrinfo", "socket.socket.connect"):
            self.enterContext(patch(name, side_effect=AssertionError("No network")))
        self.requests = []

    def fixture(self, data, status=200, headers=None):
        async def chunks(size):
            value = data() if callable(data) else data
            yield value if isinstance(value, bytes) else json.dumps(value).encode()

        @asynccontextmanager
        async def send(session, method, url, **kwargs):
            self.assertFalse(kwargs["allow_redirects"])
            self.requests.append((method, url, dict(session.headers), kwargs))
            body = unittest.mock.Mock(iter_chunked=chunks)
            yield unittest.mock.Mock(status=status, headers=headers or {}, content=body)

        return patch.object(transport.aiohttp.ClientSession, "request", send)

    async def call(self, slug, tool, **args):
        reply = await server.build_server(slug).call_tool(tool, args)
        self.assertFalse(reply.is_error)
        return json.loads(reply.content[0].text)

    async def test_stdio_xiaohongshu(self):
        params = StdioServerParameters(
            command=sys.executable, args=["-I", "-B", server.__file__, "xiaohongshu"]
        )
        async with stdio_client(params) as (read, write), ClientSession(read, write) as client:
            await client.initialize()
            tools = (await client.list_tools()).tools
            self.assertEqual([t.name for t in tools], ["organize_note", "draft_note"])
            self.assertTrue(
                all(t.annotations.read_only_hint and not t.annotations.open_world_hint for t in tools)
            )
            note = await client.call_tool(
                "organize_note",
                {"shared_text": "标题\n笔记 #旅行[话题]# #旅行 https://xhslink.com/a/1?xsec_token=hidden"},
            )
            self.assertEqual(
                json.loads(note.content[0].text),
                {
                    "sources": ["https://xhslink.com/a/1"],
                    "heading": "标题",
                    "body": "笔记",
                    "hashtags": ["旅行"],
                },
            )
            draft = await client.call_tool(
                "draft_note", {"title": "预览", "paragraphs": ["A", "B"], "hashtags": ["#旅行", "旅行"]}
            )
            result = json.loads(draft.content[0].text)
            self.assertEqual(result["body"], "A\n\nB\n\n#旅行")
            self.assertTrue(result["review_required"])
            self.assertTrue((await client.call_tool("draft_note", {"title": "", "paragraphs": []})).is_error)

    async def test_minimal_service_scope(self):
        expected = {
            "rss": ["read_feed"],
            "youtube": ["search_videos", "video_details"],
            "bilibili": ["video_metadata"],
            "weibo": ["read_timeline"],
            "reddit": ["subreddit_posts"],
            "xiaohongshu": ["organize_note", "draft_note"],
            "siyuan": ["list_notebooks", "search_blocks"],
            "zotero": ["search_library"],
            "webdav": ["list_folder"],
            "discord": ["channel_messages"],
            "dingtalk": ["dingtalk_events"],
            "wecom": ["wecom_document"],
            "microsoft-365": ["inbox_messages", "calendar_events"],
            "onedrive": ["drive_items"],
            "apple-notes": ["search_apple_notes"],
        }
        self.assertEqual(set(expected), set(server.TOOLS))
        for name, names in expected.items():
            tools = await server.build_server(name).list_tools()
            self.assertEqual([tool.name for tool in tools], names)
            self.assertTrue(all(tool.annotations.read_only_hint for tool in tools))
            for tool in tools:
                self.assertFalse(
                    set(tool.input_schema["properties"]) & {"token", "headers", "password", "server"}
                )
        with self.assertRaises(ToolError):
            await self.call("reddit", "channel_messages", channel_id="123")

    async def test_productivity_stdio_discovery_without_accounts(self):
        for slug, names, key in (
            ("dingtalk", ["dingtalk_events"], "DINGTALK_USER_ACCESS_TOKEN"),
            ("wecom", ["wecom_document"], "WECOM_ACCESS_TOKEN"),
            ("microsoft-365", ["inbox_messages", "calendar_events"], "M365_GRAPH_ACCESS_TOKEN"),
            ("onedrive", ["drive_items"], "ONEDRIVE_GRAPH_ACCESS_TOKEN"),
            ("apple-notes", ["search_apple_notes"], None),
        ):
            params = StdioServerParameters(
                command=sys.executable,
                args=["-I", "-B", server.__file__, slug],
                env={key: ""} if key else {},
            )
            with self.subTest(slug=slug):
                async with stdio_client(params) as (read, write), ClientSession(read, write) as client:
                    await client.initialize()
                    self.assertEqual([tool.name for tool in (await client.list_tools()).tools], names)
                    if key:
                        args = {"document_id": "abc"} if slug == "wecom" else {}
                        reply = await client.call_tool(names[0], args)
                        self.assertTrue(reply.is_error)
                        self.assertIn(key, reply.content[0].text)

    async def test_graph_metadata_and_isolated_tokens(self):
        message = {
            "subject": "Weekly update",
            "from": {"emailAddress": {"address": "sender@example.com"}},
            "receivedDateTime": "2026-11-03T10:00:00Z",
            "body": {"content": "private"},
        }
        with self.fixture({"value": [message, message]}):
            result = await self.call("microsoft-365", "inbox_messages", limit=1)
        self.assertEqual(
            result["messages"],
            [
                {
                    "subject": "Weekly update",
                    "sender": "sender@example.com",
                    "received": message["receivedDateTime"],
                }
            ],
        )
        base = "https://graph.microsoft.com/v1.0/me/"
        method, url, headers, args = self.requests[-1]
        self.assertEqual((method, url), ("GET", base + "mailFolders/inbox/messages"))
        self.assertEqual(headers["Authorization"], "Bearer private-m365")
        self.assertEqual(
            args["params"],
            {
                "$select": "subject,from,receivedDateTime",
                "$top": "1",
                "$orderby": "receivedDateTime desc",
            },
        )
        start = {"dateTime": "2026-11-03T10:00:00", "timeZone": "UTC"}
        event = {"subject": "Planning", "start": {**start, "extra": "private"}, "body": "private"}
        with self.fixture({"value": [event]}):
            result = await self.call("microsoft-365", "calendar_events")
        self.assertEqual(result["events"], [{"subject": "Planning", "start": start, "end": {}}])
        self.assertEqual(self.requests[-1][1], base + "calendar/events")
        self.assertEqual(self.requests[-1][3]["params"]["$select"], "subject,start,end")
        folder = {"name": "Work", "size": 32, "folder": {}, "webUrl": "private"}
        with self.fixture({"value": [folder]}):
            result = await self.call("onedrive", "drive_items")
        self.assertEqual(result["items"], [{"name": "Work", "size": 32, "folder": True}])
        method, url, headers, args = self.requests[-1]
        self.assertEqual((method, url), ("GET", base + "drive/root/children"))
        self.assertEqual(headers["Authorization"], "Bearer private-onedrive")
        self.assertEqual(args["params"]["$select"], "name,size,folder")
        with self.fixture({"value": []}):
            self.assertEqual(await self.call("onedrive", "drive_items"), {"items": []})
        del os.environ["ONEDRIVE_GRAPH_ACCESS_TOKEN"]
        with self.assertRaisesRegex(ToolError, "ONEDRIVE_GRAPH_ACCESS_TOKEN"):
            await self.call("onedrive", "drive_items")

    async def test_productivity_token_reflections(self):
        long_token = "private-m365-" + "x" * 1500
        os.environ["M365_GRAPH_ACCESS_TOKEN"] = long_token
        for slug, name, args, data in (
            ("microsoft-365", "inbox_messages", {}, {"value": [{"subject": long_token}]}),
            ("onedrive", "drive_items", {}, {"value": [{"name": "private-onedrive"}]}),
            (
                "wecom",
                "wecom_document",
                {"document_id": "abc"},
                {"errcode": 0, "doc_base_info": {"doc_name": "private-wecom"}},
            ),
            (
                "dingtalk",
                "dingtalk_events",
                {},
                {"unionId": "uid", "events": [{"summary": "private-dingtalk"}]},
            ),
        ):
            with (
                self.subTest(slug=slug),
                self.fixture(data),
                self.assertRaisesRegex(ToolError, "withheld") as caught,
            ):
                await self.call(slug, name, **args)
            self.assertNotIn("private-", str(caught.exception))

    async def test_dingtalk_profile_and_week(self):
        event = {"summary": "Meeting", "start": {"date": "2026-12-11"}, "description": "private"}
        data = iter([{"unionId": "test_01"}, {"events": [event, event]}])
        with self.fixture(lambda: next(data)):
            result = await self.call("dingtalk", "dingtalk_events", limit=1)
        self.assertEqual(result["events"], [{"summary": "Meeting", "start": event["start"], "end": {}}])
        base = "https://api.dingtalk.com/v1.0/"
        self.assertEqual(self.requests[0][:2], ("GET", base + "contact/users/me"))
        self.assertEqual(
            self.requests[1][:2], ("GET", base + "calendar/users/test_01/calendars/primary/events")
        )
        for _, _, headers, _ in self.requests:
            self.assertEqual(headers["x-acs-dingtalk-access-token"], "private-dingtalk")
        params = self.requests[1][3]["params"]
        self.assertEqual(params["maxResults"], "1")
        self.assertTrue(params["timeMin"].endswith(".000Z"))
        self.assertEqual(
            datetime.fromisoformat(params["timeMax"]) - datetime.fromisoformat(params["timeMin"]),
            timedelta(days=7),
        )
        with self.fixture({"unionId": "../other"}), self.assertRaisesRegex(ToolError, "profile"):
            await self.call("dingtalk", "dingtalk_events")
        self.assertEqual(len(self.requests), 3)

    async def test_wecom_document_metadata(self):
        info = {"doc_name": "Work", "create_time": 1, "modify_time": 2, "doc_type": 3, "owner": "private"}
        with self.fixture({"errcode": 0, "doc_base_info": info}):
            result = await self.call("wecom", "wecom_document", document_id="abc")
        self.assertEqual(
            result, {"doc_name": "Work", "create_time": "1", "modify_time": "2", "doc_type": "3"}
        )
        method, url, headers, args = self.requests[-1]
        self.assertEqual(
            (method, url), ("POST", "https://qyapi.weixin.qq.com/cgi-bin/wedoc/get_doc_base_info")
        )
        self.assertEqual(headers["Content-Type"], "application/json")
        self.assertEqual(json.loads(args["data"]), {"docid": "abc"})
        self.assertEqual(args["params"], {"access_token": "private-wecom"})
        with (
            self.fixture({"errcode": 40014, "errmsg": "private-wecom"}),
            self.assertRaisesRegex(ToolError, "WeCom") as caught,
        ):
            await self.call("wecom", "wecom_document", document_id="abc")
        self.assertNotIn("private-wecom", str(caught.exception))

    async def test_apple_notes_title_metadata(self):
        title = '备忘录 "quoted"\n-e 1+1'
        launch = self.enterContext(patch.object(desktop.asyncio, "create_subprocess_exec"))
        if sys.platform != "darwin":
            with self.assertRaisesRegex(ToolError, "macOS"):
                await self.call("apple-notes", "search_apple_notes", title=title)
            launch.assert_not_awaited()
            return
        with self.assertRaisesRegex(ToolError, "Invalid title"):
            await self.call("apple-notes", "search_apple_notes", title="a\x00b")
        launch.assert_not_awaited()
        note = {"title": title, "modified": "2026-11-03T10:00:00Z"}
        output = json.dumps([{**note, "body": "private"}, note]).encode()
        proc = Mock(returncode=0, communicate=AsyncMock(return_value=(output, None)))
        launch.return_value = proc
        result = await self.call("apple-notes", "search_apple_notes", title=title, limit=1)
        self.assertEqual(result, {"notes": [note]})
        self.assertEqual(
            launch.await_args.args, ("/usr/bin/osascript", "-l", "JavaScript", "-e", desktop._NOTES)
        )
        self.assertNotIn(title, str(launch.await_args))
        self.assertEqual(launch.await_args.kwargs["env"], {"PATH": "/usr/bin:/bin"})
        self.assertEqual(json.loads(proc.communicate.await_args.args[0]), {"title": title, "limit": 1})
        proc.returncode = 1
        with self.assertRaisesRegex(ToolError, "Automation"):
            await self.call("apple-notes", "search_apple_notes", title=title)
        proc.returncode = None
        proc.wait = AsyncMock()
        proc.communicate.side_effect = TimeoutError()
        with self.assertRaisesRegex(ToolError, "timed out"):
            await self.call("apple-notes", "search_apple_notes", title=title)
        proc.kill.assert_called_once()
        proc.wait.assert_awaited_once()

    async def test_feed_formats_and_limits(self):
        url = "https://feeds.example/feed.xml"
        with self.fixture(
            b"<rss><channel><title>News</title><item><title>A</title><link>/a</link></item><item/></channel></rss>"
        ):
            feed = await self.call("rss", "read_feed", url=url, limit=1)
            self.assertEqual(len(feed["items"]), 1)
            self.assertEqual(feed["items"][0]["url"], "https://feeds.example/a")
        with self.fixture(
            b'<feed xmlns="http://www.w3.org/2005/Atom"><entry><link href="/b"/><summary>Atom</summary></entry></feed>'
        ):
            feed = await self.call("rss", "read_feed", url=url)
            self.assertEqual(feed["items"][0]["summary"], "Atom")
        for xml in (b"<!DOCTYPE rss><rss/>", b"<html/>", b"bad"):
            with self.fixture(xml), self.assertRaises(ToolError):
                await self.call("rss", "read_feed", url=url)
        with self.fixture(b"x" * (transport.MAX_BYTES + 1)), self.assertRaisesRegex(ToolError, "2 MiB"):
            await self.call("rss", "read_feed", url=url)
        with self.fixture(b"", headers={"Content-Encoding": "gzip"}), self.assertRaises(ToolError):
            await self.call("rss", "read_feed", url=url)
        with (
            self.fixture(b"", 302, {"Location": "https://127.0.0.1/"}),
            self.assertRaisesRegex(ToolError, "302"),
        ):
            await self.call("rss", "read_feed", url=url)

    async def test_compression_is_bounded(self):
        headers = {"Content-Encoding": "gzip"}
        url = "https://feeds.example/feed.xml"
        with self.fixture(
            gzip.compress(b"<rss><channel><title>Test</title></channel></rss>"), headers=headers
        ):
            self.assertEqual((await self.call("rss", "read_feed", url=url))["title"], "Test")
        with (
            self.fixture(gzip.compress(b"x" * (transport.MAX_BYTES + 1)), headers=headers),
            self.assertRaisesRegex(ToolError, "2 MiB"),
        ):
            await self.call("rss", "read_feed", url=url)

    async def test_untrusted_destinations(self):
        for url in (
            "file:///tmp/a",
            "http://example.org/",
            "https://user:pw@example.org",
            "https://example.org:8080",
            "https://127.0.0.1/feed",
            "https://[::1]/feed",
        ):
            with self.subTest(url=url), self.assertRaises(ToolError):
                await self.call("rss", "read_feed", url=url)
        for address in (
            "127.0.0.1",
            "10.1.2.3",
            "169.254.169.254",
            "::1",
            "fe80::1",
            "224.0.0.1",
            "::ffff:127.0.0.1",
            "64:ff9b::7f00:1",
        ):
            info = (
                socket.AF_INET6 if ":" in address else socket.AF_INET,
                socket.SOCK_STREAM,
                0,
                "",
                (address, 443),
            )
            with self.subTest(address=address), self.assertRaises(ToolError):
                transport.public_socket(info)
        with self.assertRaises(ToolError):
            transport.loopback_socket((socket.AF_INET, socket.SOCK_STREAM, 0, "", ("10.0.0.2", 6806)))

    async def test_public_video_and_api(self):
        with self.fixture(
            b'<meta property="og:title" content="A &amp; B"><meta name="author" content="User">'
        ):
            result = await self.call(
                "bilibili", "video_metadata", url="https://www.bilibili.com/video/BV0123456789/?tracking=1"
            )
            self.assertEqual(result["title"], "A & B")
            self.assertEqual(self.requests[-1][1], "https://www.bilibili.com/video/BV0123456789/")
        with self.assertRaises(ToolError):
            await self.call("bilibili", "video_metadata", url="https://example.org/video/av123")
        video = {"id": {"videoId": "abc12345678"}, "snippet": {"title": "Test", "channelTitle": "Creator"}}
        with self.fixture({"items": [video]}):
            result = await self.call("youtube", "search_videos", query="test")
            self.assertEqual(result["videos"][0]["id"], "abc12345678")
            self.assertEqual(self.requests[-1][2]["X-Goog-Api-Key"], "private-youtube")
        with self.fixture({"items": [{**video, "contentDetails": {"duration": "PT3M"}}]}):
            result = await self.call("youtube", "video_details", video_id="abc12345678")
            self.assertEqual(result["duration"], "PT3M")

    async def test_social_services(self):
        with self.fixture({"statuses": [{"id": 123, "text": "test"}]}):
            result = await self.call("weibo", "read_timeline")
            self.assertEqual(result["posts"][0]["text"], "test")
            self.assertEqual(self.requests[-1][3]["params"]["access_token"], "private-weibo")
        with self.fixture({"data": {"children": [{"data": {"permalink": "/test", "title": "Hello"}}]}}):
            result = await self.call("reddit", "subreddit_posts", subreddit="example")
            self.assertEqual(result["posts"][0]["url"], "https://www.reddit.com/test")
            self.assertEqual(self.requests[-1][2]["Authorization"], "Bearer private-reddit")
            self.assertIn("(by /u/app_owner)", self.requests[-1][2]["User-Agent"])
        with self.fixture([{"id": "7", "author": {"username": "me"}, "timestamp": "today"}]):
            result = await self.call("discord", "channel_messages", channel_id="10")
            self.assertEqual(result["messages"][0]["content"], "")
            self.assertEqual(self.requests[-1][2]["Authorization"], "Bot private-discord")
        with self.assertRaises(ToolError):
            await self.call("discord", "channel_messages", channel_id="../other")
        with self.assertRaises(ToolError):
            await self.call("reddit", "subreddit_posts", subreddit="example", limit=1000)

    async def test_secrets_and_errors(self):
        del os.environ["WEIBO_ACCESS_TOKEN"]
        with self.assertRaisesRegex(ToolError, "WEIBO_ACCESS_TOKEN"):
            await self.call("weibo", "read_timeline")
        for content, status in (
            ({"statuses": [{"id": 1, "text": "private-echo"}]}, 200),
            (b"private-echo", 200),
            (b"private-echo", 403),
        ):
            os.environ["WEIBO_ACCESS_TOKEN"] = "private-echo"
            with self.fixture(content, status), self.assertRaises(ToolError) as caught:
                await self.call("weibo", "read_timeline")
            self.assertNotIn("private-echo", str(caught.exception))

    async def test_service_specific_credentials(self):
        os.environ["WEIBO_ACCESS_TOKEN"] = "unrelated"
        with self.fixture({"data": {"children": [{"data": {"permalink": "/test", "title": "unrelated"}}]}}):
            result = await self.call("reddit", "subreddit_posts", subreddit="example")
            self.assertEqual(result["posts"][0]["title"], "unrelated")
            self.assertNotIn("unrelated", str(self.requests[-1]))
        os.environ["REDDIT_USERNAME"] = "invalid\nheader"
        with self.assertRaisesRegex(ToolError, "REDDIT_USERNAME"):
            await self.call("reddit", "subreddit_posts", subreddit="example")

    async def test_local_apps(self):
        with self.fixture({"code": 0, "data": {"notebooks": [{"id": "1", "name": "Notes"}]}}):
            result = await self.call("siyuan", "list_notebooks")
            self.assertEqual(result["notebooks"][0]["name"], "Notes")
            self.assertEqual(self.requests[-1][2]["Authorization"], "Token private-siyuan")
        with self.fixture({"code": 0, "data": {"blocks": [{"id": "1", "content": "Found"}]}}):
            result = await self.call("siyuan", "search_blocks", query="note")
            self.assertEqual(result["blocks"][0]["content"], "Found")
            self.assertEqual(json.loads(self.requests[-1][3]["data"])["method"], 0)
        os.environ["SIYUAN_URL"] = "http://external.example/"
        with self.assertRaises(ToolError):
            await self.call("siyuan", "list_notebooks")
        with self.fixture(
            [{"key": "KEY1", "data": {"title": "Book", "DOI": "10.1234/book", "private": "omit"}}]
        ):
            result = await self.call("zotero", "search_library", query="Book")
            self.assertEqual(result["items"][0]["doi"], "10.1234/book")
            self.assertNotIn("private", result["items"][0])
            self.assertEqual(self.requests[-1][1], "http://127.0.0.1:23119/api/users/0/items/top")

    async def test_webdav_root(self):
        for folder in (
            "../secret",
            "%2e%2e/secret",
            "a//b",
            "/absolute",
            "https://outside",
            "a\\..\\b",
            "a/../b",
            "a/．．/b",
            "a/..;x",
            "a/%252e%252e",
        ):
            with self.subTest(folder=folder), self.assertRaises(ToolError):
                await self.call("webdav", "list_folder", folder=folder)
        xml = b"""<multistatus xmlns="DAV:">
        <response><href>/notes/my%20docs/</href></response>
        <response><href>/notes/my%20docs/child/</href><propstat><prop>
        <resourcetype><collection/></resourcetype></prop></propstat></response>
        <response><href>/other/secret</href></response></multistatus>"""
        with self.fixture(xml):
            result = await self.call("webdav", "list_folder", folder="my docs")
            self.assertEqual([item["name"] for item in result["entries"]], ["child"])
            self.assertTrue(result["entries"][0]["folder"])
            method, url, headers, _ = self.requests[-1]
            self.assertEqual(
                (method, url, headers["Depth"]), ("PROPFIND", "https://nas.example/notes/my%20docs/", "1")
            )
        os.environ["WEBDAV_URL"] = "http://nas.example/root"
        with self.assertRaises(ToolError):
            await self.call("webdav", "list_folder")


if __name__ == "__main__":
    unittest.main()
