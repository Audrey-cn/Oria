import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildShowcaseCronJobs, showcaseCronProfiles } from '../fixtures/showcase-cron';
import { hostPythonExecutable, hostRuntimeAvailable } from './helpers/oria-core-host-python';

describe('Connector-First guardrail', () => {
  it.skipIf(!hostRuntimeAvailable)(
    'reaches desktop and Oria cron system prompts, including resumed chats',
    () => {
      const home = mkdtempSync(path.join(tmpdir(), 'oria-connector-guardrail-'));
      try {
        const script = `
import json
import os
from types import SimpleNamespace
from unittest.mock import patch
from agent.conversation_loop import _stored_prompt_matches_runtime
from agent.system_prompt import platform_hint
from cron.jobs import get_due_jobs, list_jobs, save_jobs
from cron import scheduler
from cron.scheduler import _resolve_cron_enabled_toolsets
from toolsets import resolve_toolset

def agent(platform):
    return SimpleNamespace(platform=platform, _platform_hint_overrides={platform: {"replace": "Custom hint"}})

os.environ.pop("ORIA_SHARED_DESKTOP_TARGET", None)
desktop = agent("desktop")
desktop_hint = platform_hint(desktop)
standalone_cron = platform_hint(agent("cron"))
os.environ["ORIA_SHARED_DESKTOP_TARGET"] = os.path.join(os.environ["ORIA_CORE_HOME"], "target.json")
cron_hint = platform_hint(agent("cron"))
delegate_hint = platform_hint(agent("subagent"))
jobs = json.loads(input())
save_jobs(jobs)
config = {"mcp_servers": {"gmail": {"enabled": True, "url": "https://example.test"}}}
with (
    patch.object(scheduler, "_load_prefill_messages"),
    patch.object(scheduler, "_preflight_or_block", return_value=None),
    patch.object(scheduler, "_resolve_job_runtime", side_effect=lambda job, job_id, jc: ({}, jc.model)),
    patch.object(scheduler, "_resolve_job_reasoning_config"),
    patch.object(scheduler, "_job_fallback_chain"),
    patch.object(scheduler, "_load_credential_pool"),
    patch.object(scheduler, "_cron_preflight_enabled", return_value=False),
    patch.object(scheduler, "_init_cron_mcp_tools") as init_mcp,
):
    jc = SimpleNamespace(cfg=config, model="fixture")
    for job in jobs:
        scheduler._resolve_cron_agent_setup(job, job["id"], job["name"], jc)
    scheduler._resolve_cron_agent_setup({"enabled_toolsets": []}, "tool-free", "Tool-free job", jc)
    scheduler._resolve_cron_agent_setup({}, "connector-job", "Connector job", jc)
print(json.dumps({
    "hints": [desktop_hint, cron_hint, delegate_hint],
    "standaloneCron": standalone_cron,
    "staleAccepted": _stored_prompt_matches_runtime(desktop, "Existing prompt"),
    "updatedAccepted": _stored_prompt_matches_runtime(desktop, desktop_hint),
    "pausedIds": [job["id"] for job in list_jobs(include_disabled=True) if job["state"] == "paused"],
    "dueJobs": get_due_jobs(),
    "mcpInitJobs": [call.args[0] for call in init_mcp.call_args_list],
    "tools": [sorted({tool for name in _resolve_cron_enabled_toolsets(job, config)
                      for tool in resolve_toolset(name)}) for job in jobs],
}))
`;
        const jobs = showcaseCronProfiles.flatMap((profile) =>
          buildShowcaseCronJobs(profile, home)
        );
        const result = JSON.parse(
          execFileSync(hostPythonExecutable!, ['-B', '-c', script], {
            cwd: path.resolve('runtime/oria-engine'),
            encoding: 'utf8',
            env: { ...process.env, ORIA_CORE_HOME: home },
            input: JSON.stringify(jobs),
          })
        );
        for (const hint of result.hints) {
          expect(hint).toContain('Connector-First');
          expect(hint).toContain('websiteAvailable');
          expect(hint).toContain('Partners share browser sign-in, not connector grants');
          expect(hint).toContain('refusal or uncertain outcome');
          expect(hint).toContain('authorized Oria Connector or MCP tool');
          expect(hint).toMatch(/missing.*disabled.*authorization failure.*stop.*immediately/);
          expect(hint).toContain('Settings → Connections & Channels → MCP servers');
          expect(hint).toMatch(/Never .*osascript\/AppleScript.*Mail\.app/);
          expect(hint).toMatch(/browser cookies or profiles/);
          expect(hint).toMatch(/download or install a browser/);
        }
        expect(result.hints[1]).toMatch(
          /scheduled run's final response instead of returning \[SILENT\]/
        );
        expect(result.standaloneCron).toBe('Custom hint');
        expect(result.staleAccepted).toBe(false);
        expect(result.updatedAccepted).toBe(true);
        expect(result.pausedIds.sort()).toEqual(jobs.map((job) => job.id).sort());
        expect(result.dueJobs).toEqual([]);
        expect(result.mcpInitJobs).toEqual(['connector-job']);
        expect(result.tools).toEqual(jobs.map(() => ['read_file', 'search_files']));
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  );

  it('directs users to connector authorization in the Oria settings manual', () => {
    const manual = readFileSync(
      'resources/oria-core-skills/oria-settings-and-surface/SKILL.md',
      'utf8'
    );
    expect(manual).toContain('Connector-First');
    expect(manual).toContain('Settings → Connections & Channels → MCP servers');
  });
});

describe('showcase cron jobs', () => {
  it.each(showcaseCronProfiles)('seeds only paused local workspace routines for %s', (profile) => {
    const workdir = path.resolve('tests/fixtures');
    const jobs = buildShowcaseCronJobs(profile, workdir);
    expect(jobs.length).toBeGreaterThan(0);
    for (const job of jobs) {
      expect(job).toMatchObject({
        workdir,
        enabled: false,
        state: 'paused',
        next_run_at: null,
        deliver: 'local',
        terminal_backend: 'local',
        enabled_toolsets: ['file_read', 'no_mcp'],
      });
      expect(job.prompt).toContain(`只读检查当前配置的本地工作区 ${JSON.stringify(workdir)}`);
      expect(`${job.name} ${job.prompt.replace(JSON.stringify(workdir), '')}`).not.toMatch(
        /mail|outlook|inbox|ticket|osascript|applescript|cookie|AhaCloud|地区申请|邮件|收件箱|工单|抓取/i
      );
    }
  });
});
