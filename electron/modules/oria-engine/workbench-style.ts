import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import uiCards from '../../../resources/oria-core-skills/oria-ui-cards/SKILL.md?raw';
import settingsAndSurface from '../../../resources/oria-core-skills/oria-settings-and-surface/SKILL.md?raw';
import workflowGuide from '../../../resources/oria-core-skills/oria-workflow-guide/SKILL.md?raw';
import { buildWorkbenchFormattingInstruction } from '../response-policy/stylePolicy';
import type { OriaCoreSessionCreateOptions } from './service-types';

const WORKBENCH_SKILL = 'oria-workbench-formatting-v2';
const CURATED_SKILL = 'oria-curated-skill-creation-v1';
const WEB_ROUTING_SKILL = 'oria-web-tool-routing-v1';
const WEB_TOOL_ROUTING_INSTRUCTION = [
  'Web lookup vs browser routing (match the tool to what the user can actually see):',
  '- Background lookups (web search, repository/docs lookup, API queries, reading static pages): use `web_search`, `web_extract`, or CLI/API calls. Do NOT open any browser for routine information retrieval.',
  '- To show a page to the user, or to read what the user currently sees in the built-in browser pane: use `desktop_preview` (`open` / `read` / `close`). This is the only tool that reaches the visible built-in pane, including a local `localhost` dev server preview.',
  '- Automated multi-step interaction with a public site (JS-rendered pages, clicking, screenshots): use `browser_exec`. It drives a separate automation browser, not the visible built-in pane; by default it is a background headless Chromium the user cannot see. Do not tell the user it is showing them the page. Use `desktop_preview` if they need to see it.',
  '- Account websites use only the connector card and the user-selected built-in tab. On explicit interactive requests use desktop_preview inspect_page, fill_draft or submit_form. The user chooses read once or temporary read and fill. Fill requested fields sequentially. Submission requires a separate user request and final approval. Never use `browser_exec` or other generic browser tools to operate an account, fill credentials or bypass a refusal.',
].join('\n');
const CURATED_INSTRUCTION = [
  'Curated skill creation mode:',
  'Create or promote a permanent skill only when its workflow has repeated at least 3 times, or is explicitly identified as high-value and reusable.',
  'Before creating, present a brief proposal card with the skill name, repetition evidence or reusable value, and intended scope.',
  'Keep one-off task details in the current session; reuse an existing skill when it already covers the workflow.',
].join('\n');

/** Resolve and validate the owning profile's skills directory without following symlinks. */
async function resolveProfileSkillRoot(
  profileInput: string | null | undefined,
  home: string
): Promise<string> {
  const profile = profileInput?.trim().toLowerCase();
  if (profile && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(profile)) {
    throw new Error('Invalid Oria Core Workbench profile');
  }
  let profileHome = home;
  if (profile && profile !== 'default') {
    const profiles = path.join(home, 'profiles');
    if (!(await lstat(profiles)).isDirectory())
      throw new Error('Invalid Oria Core profiles directory');
    profileHome = path.join(profiles, profile);
  }
  // A profile must already exist; never create one or follow a profile/skills
  // symlink while publishing application-owned files.
  if (!(await lstat(profileHome)).isDirectory())
    throw new Error('Invalid Oria Core profile directory');
  return path.join(profileHome, 'skills');
}

/** Publish the latest app-owned Oria desktop manuals into a profile's skills directory (idempotent). */
export async function publishOriaDesktopSkills(
  profile: string | null | undefined,
  home?: string
): Promise<void> {
  if (!home) return;
  const skillRoot = await resolveProfileSkillRoot(profile, home);
  // Installed in the owning profile, but only read into context by skill_view.
  for (const [name, content] of Object.entries({
    'oria-ui-cards': uiCards,
    'oria-settings-and-surface': settingsAndSurface,
    'oria-workflow-guide': workflowGuide,
  })) {
    await publishSkillFile(skillRoot, name, content, true);
  }
}

/** Publish app-owned guidance, then use Oria Core' supported additive skill preload. */
export async function oriaCoreSessionPreloadedSkills(
  options: OriaCoreSessionCreateOptions,
  home?: string
): Promise<string[]> {
  const skills = [...new Set(options.skills ?? [])];
  const workbench = options.workbenchStyle && options.title !== 'Bot Chat';
  if (!home) {
    if (workbench) throw new Error('Workbench formatting requires a Oria Core instance home');
    return skills;
  }
  const skillRoot = await resolveProfileSkillRoot(options.profile, home);
  // Installed in the owning profile, but only read into context by skill_view.
  for (const [name, content] of Object.entries({
    'oria-ui-cards': uiCards,
    'oria-settings-and-surface': settingsAndSurface,
    'oria-workflow-guide': workflowGuide,
  })) {
    await publishSkillFile(skillRoot, name, content, true);
  }
  if (!workbench) return skills;
  await publishWorkbenchSkill(
    skillRoot,
    WORKBENCH_SKILL,
    'Compact output formatting for Oria Workbench sessions.',
    buildWorkbenchFormattingInstruction()
  );
  await publishWorkbenchSkill(
    skillRoot,
    WEB_ROUTING_SKILL,
    'Default to background web tools for lookups; use visual browser only when needed.',
    WEB_TOOL_ROUTING_INSTRUCTION
  );
  const guidance = [WORKBENCH_SKILL, WEB_ROUTING_SKILL];
  if (options.skillCreationMode === 'curated') {
    await publishWorkbenchSkill(
      skillRoot,
      CURATED_SKILL,
      'Permanent skill promotion guidance for curated Oria Workbench sessions.',
      CURATED_INSTRUCTION
    );
    guidance.push(CURATED_SKILL);
  }
  // New Workbench sessions may inherit the old preload list. Never rewrite a
  // v1 file on disk or change what a restored v1 session reads.
  const current = skills.filter((name) => name !== 'oria-workbench-formatting-v1');
  return [...new Set([...current, ...guidance])];
}

async function publishWorkbenchSkill(
  skillRoot: string,
  name: string,
  description: string,
  instruction: string
): Promise<void> {
  const content = [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    '---',
    '',
    instruction,
    '',
  ].join('\n');
  await publishSkillFile(skillRoot, name, content, false);
}

async function publishSkillFile(
  skillRoot: string,
  name: string,
  content: string,
  overwrite: boolean
): Promise<void> {
  const directory = path.join(skillRoot, name);
  for (const parent of [skillRoot, directory]) {
    await mkdir(parent, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (!(await lstat(parent)).isDirectory()) throw new Error('Invalid Workbench skill directory');
  }
  const file = path.join(directory, 'SKILL.md');
  const temporary = path.join(directory, `.${randomUUID()}.tmp`);
  try {
    // Publish complete bytes so concurrent sessions only see finished skills.
    await writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
    try {
      await link(temporary, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const entry = await lstat(file);
      if (!entry.isFile()) {
        throw new Error('Workbench formatting skill path is occupied by another file');
      }
      const existingContent =
        entry.size === Buffer.byteLength(content) ? await readFile(file, 'utf8') : null;
      if (existingContent === content) return;
      if (!overwrite) {
        throw new Error('Workbench formatting skill path is occupied by another file');
      }
      await rename(temporary, file);
    }
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}
