"""Fixed read-only operations for personal productivity services."""

import asyncio
import json
import os
import re
import sys
from datetime import UTC, datetime, timedelta
from urllib.parse import quote

from mcp.server.mcpserver.exceptions import ToolError

from . import graph_auth
from .transport import Limit, Query, Unauthorized, excerpt, json_request, setting


async def _graph(path, fields, limit, *, drive=False, order=None):
    key = "ONEDRIVE_GRAPH_ACCESS_TOKEN" if drive else "M365_GRAPH_ACCESS_TOKEN"
    params = {"$select": fields, "$top": str(limit)}
    if order:
        params["$orderby"] = order
    service = "onedrive" if drive else "microsoft-365"
    session = os.environ.get(graph_auth.SESSION)
    token = await graph_auth.access_token(service, session) if session else setting(key)

    async def fetch(bearer):
        return await json_request(
            "https://graph.microsoft.com/v1.0/me/" + path,
            headers={"Authorization": "Bearer " + bearer},
            params=params,
        )

    try:
        result = await fetch(token)
    except Unauthorized:
        if not session:
            raise
        token = await graph_auth.access_token(service, session, rejected=token)
        result = await fetch(token)
    # The generic stdio guard sees only static credentials. Inspect rotated
    # bearer values before any Graph fields are truncated for display.
    if session:
        encoded = json.dumps(result, ensure_ascii=False)
        if any(value[:64] in encoded for value in (json.dumps(token)[1:-1], quote(token, safe=""))):
            raise ToolError("Response withheld because it may contain credentials.")
    return result["value"][:limit]


async def inbox_messages(limit: Limit = 10) -> dict:
    """Read newest inbox subjects, senders and dates without message bodies."""
    rows = await _graph(
        "mailFolders/inbox/messages",
        "subject,from,receivedDateTime",
        limit,
        order="receivedDateTime desc",
    )
    return {
        "messages": [
            {
                "subject": excerpt(r.get("subject")),
                "sender": excerpt(
                    ((r.get("from") or {}).get("emailAddress") or {}).get("address")
                ),
                "received": excerpt(r.get("receivedDateTime")),
            }
            for r in rows
        ]
    }


def _event_time(value):
    return {
        key: excerpt(part, 100)
        for key, part in (value or {}).items()
        if key in ("date", "dateTime", "timeZone") and isinstance(part, str)
    }


async def calendar_events(limit: Limit = 10) -> dict:
    """List event subjects and times from the signed-in user's primary calendar."""
    rows = await _graph("calendar/events", "subject,start,end", limit)
    return {
        "events": [
            {
                "subject": excerpt(r.get("subject")),
                "start": _event_time(r.get("start")),
                "end": _event_time(r.get("end")),
            }
            for r in rows
        ]
    }


async def drive_items(limit: Limit = 10) -> dict:
    """List names and sizes in the signed-in user's OneDrive root."""
    rows = await _graph("drive/root/children", "name,size,folder", limit, drive=True)
    return {
        "items": [
            {
                "name": excerpt(r.get("name")),
                "size": int(r.get("size", 0)),
                "folder": r.get("folder") is not None,
            }
            for r in rows
        ]
    }


async def wecom_document(document_id: Query) -> dict:
    """Look up the name and dates of one WeCom document by its docid."""
    data = await json_request(
        "https://qyapi.weixin.qq.com/cgi-bin/wedoc/get_doc_base_info",
        method="POST",
        headers={"Content-Type": "application/json"},
        params={"access_token": setting("WECOM_ACCESS_TOKEN")},
        body=json.dumps({"docid": document_id}).encode(),
    )
    if data.get("errcode") != 0:
        raise ToolError(
            "WeCom rejected the request. Check document ID, token and permissions."
        )
    info = data["doc_base_info"]
    return {
        k: excerpt(info.get(k))
        for k in ("doc_name", "create_time", "modify_time", "doc_type")
    }


async def dingtalk_events(limit: Limit = 10) -> dict:
    """List events in your primary DingTalk calendar for the next seven days."""
    base = "https://api.dingtalk.com/v1.0/"
    headers = {"x-acs-dingtalk-access-token": setting("DINGTALK_USER_ACCESS_TOKEN")}
    user = await json_request(base + "contact/users/me", headers=headers)
    uid = user.get("unionId", "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", uid):
        raise ToolError(
            "Use a DingTalk user token with profile and calendar permissions."
        )
    start = datetime.now(UTC)
    end = start + timedelta(days=7)
    rows = await json_request(
        base + "calendar/users/" + uid + "/calendars/primary/events",
        params={
            "timeMin": start.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
            "timeMax": end.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
            "maxResults": str(limit),
        },
        headers=headers,
    )
    return {
        "events": [
            {
                "summary": excerpt(r.get("summary")),
                "start": _event_time(r.get("start")),
                "end": _event_time(r.get("end")),
            }
            for r in rows["events"][:limit]
        ]
    }


# Keep search terms out of process listings and out of executable source.
_NOTES = """
function run() {
    ObjC.import("Foundation");
    const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
    const input = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)));
    const notes = Application("com.apple.Notes").notes.whose({name: {_contains: input.title}})();
    const count = Math.min(notes.length, input.limit);
    const results = [];
    for (let i = 0; i < count; ++i) {
        const note = notes[i];
        results.push({title: note.name().slice(0, 300), modified: note.modificationDate()});
    }
    return JSON.stringify(results);
}
"""


async def search_apple_notes(title: Query, limit: Limit = 10) -> dict:
    """Find Apple Notes by title on macOS. Only titles and modification dates are returned."""
    if sys.platform != "darwin":
        raise ToolError("Apple Notes requires macOS.")
    if "\0" in title:
        raise ToolError("Invalid title.")
    try:
        proc = await asyncio.create_subprocess_exec(
            "/usr/bin/osascript",
            "-l",
            "JavaScript",
            "-e",
            _NOTES,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            env={"PATH": "/usr/bin:/bin"},
        )
        try:
            data = json.dumps({"title": title, "limit": limit}).encode()
            out, _ = await asyncio.wait_for(proc.communicate(data), 30)
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
    except (OSError, TimeoutError):
        raise ToolError("Apple Notes is unavailable or timed out.") from None
    if proc.returncode != 0:
        raise ToolError(
            "Check Notes access in System Settings > Privacy & Security > Automation."
        )
    return {
        "notes": [
            {"title": excerpt(n["title"], 300), "modified": excerpt(n["modified"], 64)}
            for n in json.loads(out)[:limit]
        ]
    }
