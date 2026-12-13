"""Fixed endpoints for opted-in accounts and desktop applications."""

import base64
import json
import re
import unicodedata
from typing import Annotated
from urllib.parse import quote, unquote, urlsplit

from mcp.server.mcpserver.exceptions import ToolError
from pydantic import Field

from .transport import (
    Limit,
    Query,
    excerpt,
    json_request,
    request,
    server_root,
    setting,
    xml_response,
)


async def read_timeline(limit: Limit = 10) -> dict:
    """Read recent home timeline entries allowed by the connected Weibo application."""
    data = await json_request(
        "https://api.weibo.com/2/statuses/home_timeline.json",
        params={"access_token": setting("WEIBO_ACCESS_TOKEN"), "count": limit},
    )
    if "error_code" in data:
        raise ToolError(
            "Weibo declined the request. Check application permissions and token expiry."
        )
    return {
        "posts": [
            {
                "id": str(post["id"]),
                "text": excerpt(post["text"], 1500),
                "author": excerpt(post.get("user", {}).get("screen_name")),
                "created": excerpt(post.get("created_at")),
            }
            for post in data["statuses"][:limit]
        ]
    }


async def subreddit_posts(
    subreddit: Annotated[str, Field(pattern=r"^[A-Za-z0-9_]{2,21}$")],
    limit: Limit = 10,
) -> dict:
    """Read hot posts from a Reddit community. Supply its name without r/."""
    # Reddit requires a contact handle in the User-Agent. A read-only token
    # cannot reliably identify the application owner.
    contact = setting("REDDIT_USERNAME").removeprefix("/u/").removeprefix("u/")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,32}", contact):
        raise ToolError(
            "Configure REDDIT_USERNAME with the Reddit application owner's username."
        )
    data = await json_request(
        f"https://oauth.reddit.com/r/{subreddit}/hot",
        headers={
            "Authorization": "Bearer " + setting("REDDIT_ACCESS_TOKEN"),
            "User-Agent": f"desktop:oria-connectors:v1.0 (by /u/{contact})",
        },
        params={"limit": limit, "raw_json": 1},
    )
    posts = [entry["data"] for entry in data["data"]["children"][:limit]]
    return {
        "posts": [
            {
                "title": excerpt(post["title"]),
                "author": excerpt(post.get("author")),
                "text": excerpt(post.get("selftext"), 1500),
                "score": post.get("score"),
                "url": "https://www.reddit.com" + excerpt(post["permalink"], 1000),
            }
            for post in posts
        ]
    }


async def channel_messages(
    channel_id: Annotated[str, Field(pattern=r"^[0-9]{1,20}$")],
    limit: Limit = 10,
) -> dict:
    """Read recent messages in a Discord channel the bot can access. Content may be restricted."""
    items = await json_request(
        f"https://discord.com/api/v10/channels/{channel_id}/messages",
        headers={
            "Authorization": "Bot " + setting("DISCORD_BOT_TOKEN"),
            "User-Agent": "DiscordBot (https://github.com/Audrey-cn/Oria, 1.0)",
        },
        params={"limit": limit},
    )
    return {
        "messages": [
            {
                "id": str(item["id"]),
                "author": excerpt(item["author"]["username"]),
                "content": excerpt(item.get("content"), 2000),
                "timestamp": excerpt(item["timestamp"]),
            }
            for item in items[:limit]
        ]
    }


async def _siyuan(endpoint: str, **params) -> dict:
    root = server_root("SIYUAN_URL", "http://127.0.0.1:6806")
    result = await json_request(
        f"{root}/api/{endpoint}",
        method="POST",
        configured=True,
        headers={
            "Authorization": "Token " + setting("SIYUAN_TOKEN"),
            "Content-Type": "application/json",
        },
        body=json.dumps(params).encode(),
    )
    if result["code"] != 0:
        raise ToolError(
            "SiYuan rejected the request. Check the API token and kernel version."
        )
    return result["data"]


async def list_notebooks() -> dict:
    """List the names and IDs of SiYuan notebooks, up to 100."""
    result = await _siyuan("notebook/lsNotebooks")
    return {
        "notebooks": [
            {
                "id": excerpt(item["id"]),
                "name": excerpt(item["name"]),
                "closed": item.get("closed"),
            }
            for item in result["notebooks"][:100]
        ]
    }


async def search_blocks(query: Query, limit: Limit = 10) -> dict:
    """Search SiYuan by keyword and return matching block IDs and short excerpts."""
    result = await _siyuan(
        "search/fullTextSearchBlock", query=query, method=0, page=1, pageSize=limit
    )
    return {
        "blocks": [
            {
                "id": excerpt(block["id"]),
                "notebook": excerpt(block.get("box")),
                "path": excerpt(block.get("hPath")),
                "content": excerpt(block.get("content"), 1000),
            }
            for block in (result["blocks"] or [])[:limit]
        ]
    }


async def search_library(query: Query, limit: Limit = 10) -> dict:
    """Find bibliographic metadata in the open Zotero desktop user's personal library."""
    items = await json_request(
        "http://127.0.0.1:23119/api/users/0/items/top",
        configured=True,
        headers={"Zotero-API-Version": "3"},
        params={
            "q": query,
            "qmode": "titleCreatorYear",
            "limit": limit,
            "format": "json",
        },
    )
    return {
        "items": [
            {
                "key": excerpt(item["key"]),
                "title": excerpt(item["data"].get("title")),
                "authors": excerpt(item.get("meta", {}).get("creatorSummary")),
                "date": excerpt(item["data"].get("date")),
                "doi": excerpt(item["data"].get("DOI")),
                "url": excerpt(item["data"].get("url"), 1000),
            }
            for item in items[:limit]
        ]
    }


_PROPERTIES = (
    b'<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/>'
    b"<d:getlastmodified/></d:prop></d:propfind>"
)


def _folder_path(folder: str) -> str:
    if folder == "":
        return ""
    parts = folder.rstrip("/").split("/")
    for part in parts:
        value = unicodedata.normalize("NFKC", part)
        if (
            value.strip().strip(".") == ""
            or value != value.strip()
            or re.search(r"[\\/%:?#;\x00-\x1f\x7f]", value)
        ):
            raise ToolError(
                "Use a relative folder path with plain names and no dot segments."
            )
    return "/".join(quote(part, safe="") for part in parts) + "/"


async def list_folder(
    folder: Annotated[str, Field(max_length=512)] = "",
    limit: Limit = 20,
) -> dict:
    """List immediate children of a relative WebDAV folder. Leave folder empty for the configured root."""
    url = server_root("WEBDAV_URL") + "/" + _folder_path(folder)
    username, password = setting("WEBDAV_USERNAME"), setting("WEBDAV_PASSWORD")
    if ":" in username:
        raise ToolError("WebDAV username cannot contain a colon.")
    basic = base64.b64encode(f"{username}:{password}".encode()).decode()
    data = await request(
        url,
        method="PROPFIND",
        configured=True,
        body=_PROPERTIES,
        headers={
            "Depth": "1",
            "Authorization": "Basic " + basic,
            "Content-Type": "application/xml",
        },
    )
    root = xml_response(data)
    if root.tag != "{DAV:}multistatus":
        raise ToolError("Expected a WebDAV directory response.")
    prefix = unquote(urlsplit(url).path)
    items = []
    for entry in root.findall("{DAV:}response"):
        path = unquote(urlsplit(entry.findtext("{DAV:}href", "")).path)
        if not path.startswith(prefix):
            continue
        name = path[len(prefix) :].rstrip("/")
        if not name or "/" in name or name in (".", ".."):
            continue
        items.append(
            {
                "name": excerpt(name),
                "folder": entry.find(".//{DAV:}collection") is not None,
                "bytes": excerpt(entry.findtext(".//{DAV:}getcontentlength")),
                "modified": excerpt(entry.findtext(".//{DAV:}getlastmodified")),
            }
        )
        if len(items) >= limit:
            break
    return {"entries": items}
