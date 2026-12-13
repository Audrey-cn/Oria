"""Public feed and video reading, plus offline Xiaohongshu note preparation."""

import re
from html import unescape
from html.parser import HTMLParser
from typing import Annotated
from urllib.parse import urljoin, urlsplit

from mcp.server.mcpserver.exceptions import ToolError
from pydantic import Field

from .transport import (
    Limit,
    Link,
    Query,
    excerpt,
    json_request,
    request,
    setting,
    xml_response,
)


def _text(node, *keys: str) -> str:
    for key in keys:
        child = node.find("{*}" + key)
        if child is not None:
            return "".join(child.itertext()).strip()
    return ""


def _entry(entry, url: str) -> dict:
    link = next(
        (
            item.get("href") or item.text
            for item in entry.findall("{*}link")
            if item.get("rel", "alternate") == "alternate"
        ),
        "",
    )
    target = urljoin(url, link.strip()) if link else ""
    if urlsplit(target).scheme not in ("https", "http"):
        target = ""
    return {
        "title": excerpt(_text(entry, "title")),
        "url": excerpt(target, 2048),
        "published": excerpt(
            _text(entry, "published", "pubDate", "updated", "date"), 128
        ),
        "summary": excerpt(_text(entry, "summary", "description", "content"), 1000),
    }


async def read_feed(url: Link, limit: Limit = 10) -> dict:
    """Read a public HTTPS RSS or Atom feed in document order. Provide the final URL."""
    parsed = urlsplit(url)
    if (
        not parsed.hostname
        or parsed.scheme != "https"
        or parsed.port not in (None, 443)
        or parsed.username is not None
        or "\\" in url
        or any(ord(c) < 32 for c in url)
    ):
        raise ToolError(
            "Use a public HTTPS feed URL without login details on port 443."
        )
    root = xml_response(await request(url))
    kind = root.tag.rsplit("}", 1)[-1]
    if kind not in ("rss", "feed", "RDF"):
        raise ToolError("Expected an RSS or Atom feed.")
    channel = root.find("{*}channel")
    if kind == "rss" and channel is None:
        raise ToolError("Missing RSS channel.")
    parent = channel if kind == "rss" else root
    entries = parent.findall("{*}entry" if kind == "feed" else "{*}item")
    return {
        "title": excerpt(_text(channel if channel is not None else root, "title")),
        "items": [_entry(item, url) for item in entries[:limit]],
    }


class _PageMetadata(HTMLParser):
    def __init__(self):
        super().__init__()
        self.values = {}

    def handle_starttag(self, tag, attrs):
        if tag == "meta":
            attrs = dict(attrs)
            name = attrs.get("property") or attrs.get("name")
            if name in ("og:title", "og:description", "description", "author"):
                self.values[name] = excerpt(attrs.get("content"), 1200)


async def video_metadata(url: Link) -> dict:
    """Read public HTML metadata from a full Bilibili /video/BV… or /video/av… URL."""
    parsed = urlsplit(url)
    match = re.fullmatch(r"/video/(BV[A-Za-z0-9]{10}|av[0-9]{1,20})/?", parsed.path)
    if (
        parsed.scheme != "https"
        or parsed.netloc.lower() not in ("www.bilibili.com", "bilibili.com")
        or not match
    ):
        raise ToolError("Provide the full HTTPS Bilibili video URL.")
    canonical = f"https://www.bilibili.com/video/{match[1]}/"
    parser = _PageMetadata()
    parser.feed((await request(canonical)).decode("utf-8", "replace"))
    data = parser.values
    if not data.get("og:title"):
        raise ToolError(
            "Public video metadata is unavailable. Check the full video URL."
        )
    return {
        "title": data["og:title"],
        "url": canonical,
        "author": data.get("author", ""),
        "description": data.get("og:description") or data.get("description", ""),
    }


async def _youtube(resource: str, **params) -> list:
    result = await json_request(
        f"https://youtube.googleapis.com/youtube/v3/{resource}",
        headers={"X-Goog-Api-Key": setting("YOUTUBE_API_KEY")},
        params=params,
    )
    return result["items"]


def _video(item: dict, video_id: str) -> dict:
    snippet = item["snippet"]
    return {
        "id": video_id,
        "url": f"https://www.youtube.com/watch?v={video_id}",
        "title": unescape(excerpt(snippet["title"])),
        "channel": excerpt(snippet["channelTitle"]),
        "published": excerpt(snippet.get("publishedAt")),
        "description": excerpt(snippet.get("description"), 1000),
    }


async def search_videos(query: Query, limit: Limit = 5) -> dict:
    """Search public YouTube videos by keyword. Uses YouTube Data API quota."""
    items = await _youtube(
        "search", part="snippet", type="video", q=query, maxResults=limit
    )
    return {"videos": [_video(item, item["id"]["videoId"]) for item in items[:limit]]}


async def video_details(
    video_id: Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]{11}$")],
) -> dict:
    """Read one YouTube video's details, duration and public view count by video ID."""
    items = await _youtube(
        "videos", part="snippet,contentDetails,statistics", id=video_id
    )
    if not items:
        raise ToolError("Video not found or not publicly available.")
    item = items[0]
    return {
        **_video(item, video_id),
        "duration": item["contentDetails"]["duration"],
        "views": item.get("statistics", {}).get("viewCount"),
    }


_SHARED_LINK = re.compile(r"https?://[^\s<>，。！？、]+", re.IGNORECASE)
_TAG = re.compile(r"#([^\s#\[，。！？、,!?]{1,50})(?:\[话题\]#)?")


def _note_link(link: str) -> str:
    parsed = urlsplit(link)
    if parsed.netloc.lower() not in (
        "www.xiaohongshu.com",
        "xiaohongshu.com",
        "xhslink.com",
        "www.xhslink.com",
    ):
        return ""
    # A share query can contain tracking identifiers and temporary access tokens.
    return f"https://{parsed.netloc.lower()}{parsed.path}"


async def organize_note(
    shared_text: Annotated[str, Field(min_length=1, max_length=12000)],
) -> dict:
    """Locally structure a user-pasted Xiaohongshu caption or share text. Never opens links."""
    links = [_note_link(link) for link in _SHARED_LINK.findall(shared_text)]
    caption = _SHARED_LINK.sub("", shared_text).strip()
    tags = list(dict.fromkeys(_TAG.findall(caption)))
    lines = [
        line.strip() for line in _TAG.sub("", caption).splitlines() if line.strip()
    ]
    sources = list(dict.fromkeys(filter(None, links)))
    if not (sources or lines or tags):
        raise ToolError("Paste a Xiaohongshu share URL or note text.")
    return {
        "sources": sources[:10],
        "heading": lines[0] if lines else "",
        "body": "\n".join(lines[1:]),
        "hashtags": tags[:50],
    }


async def draft_note(
    title: Annotated[str, Field(min_length=1, max_length=100, pattern=r"\S")],
    paragraphs: Annotated[
        list[Annotated[str, Field(min_length=1, max_length=2000, pattern=r"\S")]],
        Field(min_length=1, max_length=10),
    ],
    hashtags: Annotated[
        list[Annotated[str, Field(max_length=50)]], Field(max_length=20)
    ]
    | None = None,
) -> dict:
    """Assemble a local editable Xiaohongshu draft from supplied copy. Never saves or publishes."""
    tags = (tag.strip().strip("#").strip() for tag in hashtags or [])
    topics = list(dict.fromkeys(tag for tag in tags if tag))
    body = "\n\n".join(p.strip() for p in paragraphs)
    if topics:
        body += "\n\n" + " ".join(f"#{tag}" for tag in topics)
    return {
        "title": title.strip(),
        "body": body,
        "characters": len(body),
        "review_required": True,
    }
