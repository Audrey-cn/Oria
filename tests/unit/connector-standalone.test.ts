// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import {
  parseOriaCoreMcpCatalogPayload,
  parseOriaCoreMcpServerListPayload,
  parseOriaCoreMcpTestPayload,
  parseOriaCoreToolsetConfigPayload,
  parseOriaCoreToolsetListPayload,
} from '@electron/modules/oria-engine/capability-hub-tools';
import { hostPythonExecutable, hostRuntimeAvailable } from './helpers/oria-core-host-python';

// Exercise the same routes and parsers as the desktop. Substitute only remote
// tool discovery. In particular, keep the real per-profile OAuth check.
const scenario = String.raw`
import asyncio, contextlib, io, json, os, sys
from pathlib import Path
from unittest.mock import patch

def offline(event, args):
    if event in ("socket.connect", "socket.getaddrinfo", "subprocess.Popen", "os.system"):
        raise PermissionError("External I/O disabled for the standalone test")

sys.addaudithook(offline)
sys.path.insert(0, sys.argv[1])
from oria_core_constants import get_oria_core_home
assert get_oria_core_home().resolve() == Path(os.environ["ORIA_CORE_HOME"]).resolve()
from oria_core_cli import mcp_catalog, mcp_config
from oria_core_cli.web_models import MCPCatalogInstall, MCPEnabledToggle, ToolsetProviderSelect
from oria_core_cli.web_routers import mcp, tools

async def snapshot():
    return {"servers": await mcp.list_mcp_servers(), "catalog": await mcp.list_mcp_catalog()}

async def exercise():
    result = {
        "initial": await snapshot(),
        "toolsets": await tools.get_toolsets(),
        "web": await tools.get_toolset_config("web"),
    }
    with (
        patch.object(mcp_catalog, "_probe_tools", return_value=None),
        patch.object(mcp_config, "_probe_single_server", return_value=[("sample", "Synthetic tool")]),
    ):
        for name in ("context7", "notion"):
            await mcp.install_mcp_catalog_entry(MCPCatalogInstall(name=name, env={}))
            result[name] = await mcp.test_mcp_server(name)
        result["added"] = await snapshot()
        await mcp.set_mcp_server_enabled("notion", MCPEnabledToggle(enabled=False))
        result["disabled"] = await snapshot()
        for name in ("notion", "context7"):
            await mcp.remove_mcp_server(name)
        result["removed"] = await snapshot()
    from oria_core_cli.config import load_config, save_config, read_user_config_raw
    config = load_config()
    config.setdefault("web", {}).update(backend="shared", search_backend="stale", extract_backend="keep")
    save_config(config)
    result["pinned"] = await tools.get_toolset_config("web")
    await tools.select_toolset_provider("web", ToolsetProviderSelect(provider="__inherit__", capability="search"))
    assert load_config()["web"]["search_backend"] == ""
    saved = read_user_config_raw()["web"]
    assert "search_backend" not in saved and saved["extract_backend"] == "keep" and saved["backend"] == "shared"
    result["reset"] = await tools.get_toolset_config("web")
    return result

with contextlib.redirect_stdout(io.StringIO()):
    result = asyncio.run(exercise())
print(json.dumps(result))
`;

it.skipIf(!hostRuntimeAvailable)(
  'offers web tools and independently manages public and OAuth services without other agents',
  () => {
    const home = mkdtempSync(join(tmpdir(), 'oria-standalone-'));
    const profile = join(home, 'profile');
    try {
      mkdirSync(profile);
      const output = execFileSync(
        hostPythonExecutable!,
        ['-I', '-B', '-c', scenario, resolve('runtime/oria-engine')],
        {
          encoding: 'utf8',
          cwd: home,
          timeout: 45_000,
          env: {
            HOME: home,
            USERPROFILE: home,
            APPDATA: home,
            LOCALAPPDATA: home,
            SystemRoot: process.env.SystemRoot,
            ORIA_CORE_HOME: profile,
            PATH: home,
            TMPDIR: home,
            TEMP: home,
            TMP: home,
            DO_NOT_TRACK: '1',
          },
        }
      );
      const result = JSON.parse(output);
      const web = parseOriaCoreToolsetListPayload(result.toolsets).find((t) => t.name === 'web');
      expect(web).toMatchObject({
        enabled: true,
        available: true,
        tools: expect.arrayContaining(['web_search', 'web_extract']),
      });
      const config = parseOriaCoreToolsetConfigPayload(result.web, 'web');
      for (const capability of ['search', 'extract']) {
        expect(config.providers).toContainEqual(
          expect.objectContaining({
            status: 'ready',
            capabilities: expect.arrayContaining([capability]),
          })
        );
      }

      expect(parseOriaCoreToolsetConfigPayload(result.pinned, 'web')).toMatchObject({
        searchPinned: true,
        extractPinned: true,
      });
      expect(parseOriaCoreToolsetConfigPayload(result.reset, 'web')).toMatchObject({
        searchPinned: false,
        extractPinned: true,
      });
      const catalog = (phase: string) =>
        parseOriaCoreMcpCatalogPayload(result[phase].catalog).entries;
      const servers = (phase: string) => parseOriaCoreMcpServerListPayload(result[phase].servers);
      for (const phase of ['initial', 'removed']) {
        expect(servers(phase)).toEqual([]);
        for (const name of ['context7', 'notion']) {
          expect(catalog(phase)).toContainEqual(
            expect.objectContaining({ name, installed: false })
          );
        }
      }
      for (const phase of ['added', 'disabled']) {
        for (const name of ['context7', 'notion']) {
          const enabled = phase === 'added' || name === 'context7';
          expect(servers(phase)).toContainEqual(expect.objectContaining({ name, enabled }));
          expect(catalog(phase)).toContainEqual(
            expect.objectContaining({ name, enabled, installed: true })
          );
        }
      }
      expect(parseOriaCoreMcpTestPayload(result.context7)).toMatchObject({
        ok: true,
        tools: [{ name: 'sample' }],
      });
      expect(parseOriaCoreMcpTestPayload(result.notion)).toMatchObject({
        ok: false,
        tools: [],
        error: expect.stringMatching(/oauth/i),
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
  60_000
);
