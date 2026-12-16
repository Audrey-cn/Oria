"""Bounded, single-request transport. Only fixed service roots may reach private hosts."""

import ipaddress
import json
import os
import socket
import ssl
import zlib
from typing import Annotated
from urllib.parse import urlsplit

import aiohttp
import truststore
from defusedxml import ElementTree
from defusedxml.common import DefusedXmlException
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import Field

Limit = Annotated[int, Field(ge=1, le=20)]
Query = Annotated[str, Field(min_length=1, max_length=300, pattern=r"\S")]
Link = Annotated[str, Field(min_length=1, max_length=2048)]
MAX_BYTES = 2 * 1024 * 1024


class Unauthorized(ToolError):
    """An authenticated read can renew an expired grant and retry once."""


def setting(key: str, default: str = "") -> str:
    value = os.getenv(key, default)
    if not value.strip() or "\r" in value or "\n" in value:
        raise ToolError(f"Configure {key} in this connector's settings.")
    return value


def server_root(key: str, default: str = "") -> str:
    root = setting(key, default).strip().rstrip("/")
    parts = urlsplit(root)
    local = parts.hostname in ("127.0.0.1", "localhost", "::1")
    if (
        not parts.hostname
        or parts.username is not None
        or parts.query
        or parts.fragment
        or "\\" in root
        or any(ord(c) < 32 for c in root)
        or (
            parts.scheme != "https"
            and not (key == "SIYUAN_URL" and local and parts.scheme == "http")
        )
    ):
        raise ToolError(
            f"Use a fixed HTTPS address in {key} without login details or a query."
        )
    return root


def loopback_socket(addr_info):
    family, kind, proto, _, address = addr_info
    if not ipaddress.ip_address(address[0]).is_loopback:
        raise ToolError("Plain HTTP is limited to local applications.")
    return socket.socket(family, kind, proto)


def public_socket(addr_info):
    # Enforce this on the actual connect candidate, after DNS (also on retries,
    # IPv6 and numeric hostnames). There is no separate unpinned lookup.
    family, kind, proto, _, address = addr_info
    ip = ipaddress.ip_address(address[0])
    if isinstance(ip, ipaddress.IPv6Address):
        ip = ip.ipv4_mapped or ip
    if (
        not ip.is_global
        or ip.is_multicast
        or ip.is_reserved
        or isinstance(ip, ipaddress.IPv6Address)
        and (ip.sixtofour or ip.teredo or ip.is_site_local)
    ):
        raise ToolError("Only public Internet addresses are allowed.")
    return socket.socket(family, kind, proto)


async def read_body(response) -> bytes:
    if not 200 <= response.status < 300:
        hint = {
            401: "Check the configured credentials.",
            403: "Check access permissions and API settings.",
            429: "Rate limited. Try again later.",
        }.get(response.status, "Check the address and service availability.")
        error = Unauthorized if response.status == 401 else ToolError
        raise error(f"HTTP {response.status}. {hint}")
    encoding = response.headers.get("Content-Encoding", "identity").lower()
    if encoding not in ("identity", "gzip"):
        raise ToolError("Unsupported content encoding.")
    data = bytearray()
    async for chunk in response.content.iter_chunked(65536):
        if len(data) + len(chunk) > MAX_BYTES:
            raise ToolError("Service response exceeds 2 MiB.")
        data.extend(chunk)
    if encoding == "gzip":
        # Cap wire bytes and decoded bytes independently. Never call flush()
        # on a partial stream, which could expand without a hard limit.
        decoder = zlib.decompressobj(wbits=16 + zlib.MAX_WBITS)
        try:
            decoded = decoder.decompress(data, MAX_BYTES + 1)
        except zlib.error:
            raise ToolError("Invalid gzip response.") from None
        if len(decoded) > MAX_BYTES:
            raise ToolError("Service response exceeds 2 MiB.")
        if not decoder.eof or decoder.unused_data:
            raise ToolError("Invalid gzip response.")
        return decoded
    return bytes(data)


async def request(
    url: str,
    *,
    method: str = "GET",
    headers=None,
    params=None,
    body=None,
    configured=False,
) -> bytes:
    # No redirects, cookies, .netrc, ambient proxy or transparent decompression.
    # Credentials never travel to a second origin, including on a 30x response.
    scheme = urlsplit(url).scheme
    if scheme == "https":
        factory = None if configured else public_socket
    elif configured and scheme == "http":
        factory = loopback_socket
    else:
        raise ToolError("Use a public HTTPS URL.")
    tls = truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    connector = aiohttp.TCPConnector(ssl=tls, socket_factory=factory)
    async with aiohttp.ClientSession(
        connector=connector,
        trust_env=False,
        auto_decompress=False,
        timeout=aiohttp.ClientTimeout(total=15, connect=6, sock_read=6),
        cookie_jar=aiohttp.DummyCookieJar(),
        headers={
            "Accept-Encoding": "gzip, identity",
            "User-Agent": "OriaDesktop/1.0",
            **(headers or {}),
        },
    ) as session:
        try:
            async with session.request(
                method,
                url,
                params=params,
                data=body,
                allow_redirects=False,
            ) as response:
                return await read_body(response)
        except TimeoutError:
            raise ToolError("Service timed out. Check the connection.") from None
        except (aiohttp.ClientError, OSError, ValueError):
            # HTTP exceptions can contain URLs with tokens and server-controlled text.
            raise ToolError(
                "Unable to reach the service. Check its address and TLS settings."
            ) from None


async def json_request(url: str, **kwargs):
    return json.loads(await request(url, **kwargs))


def xml_response(data: bytes):
    try:
        return ElementTree.fromstring(data, forbid_dtd=True)
    except (ElementTree.ParseError, DefusedXmlException, LookupError, ValueError):
        raise ToolError("Invalid or unsafe XML response.") from None


def excerpt(value, length: int = 500) -> str:
    return str(value or "")[:length]
