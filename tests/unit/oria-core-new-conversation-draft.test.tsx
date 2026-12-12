import { writeProfileModelSpeed } from '@/shared/lib/oria-core/profileModelSpeed';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import {
  useOriaCoreNewConversationDraft,
  type OriaCoreNewConversationDraftController,
} from '@/modules/oria-shell/hooks/useOriaCoreNewConversationDraft';
import type { OriaCoreLogicalProject } from '@/modules/oria-shell/model/oriaCoreLogicalProjects';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Harness({
  onReady,
}: {
  onReady: (controller: OriaCoreNewConversationDraftController) => void;
}) {
  onReady(useOriaCoreNewConversationDraft());
  return null;
}

const project: OriaCoreLogicalProject = {
  id: 'project-1',
  oriaCoreProjectId: 'oria-core-project-1',
  name: 'Workspace',
  rootPath: '/tmp/workspace',
  profile: 'default',
  isAuto: false,
  description: '',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  logicalRootKey: 'local\0/tmp/workspace',
  bindings: [
    {
      projectId: 'oria-core-project-1',
      profile: 'default',
      rootPath: '/tmp/workspace',
      name: 'Workspace',
      isAuto: false,
      lastActive: null,
    },
  ],
};

async function setup() {
  let current: OriaCoreNewConversationDraftController | null = null;
  const latest = new Proxy({} as OriaCoreNewConversationDraftController, {
    get: (_target, property: keyof OriaCoreNewConversationDraftController) => current?.[property],
  });
  let renderer!: RenderedTree;
  await act(async () => {
    renderer = create(<Harness onReady={(controller) => (current = controller)} />);
  });
  return { latest, renderer };
}

async function update<T>(callback: () => T): Promise<T> {
  let result!: T;
  await act(async () => {
    result = callback();
  });
  return result;
}

async function setupRetriedSubmission() {
  const harness = await setup();
  const { latest } = harness;
  await update(() => latest.start({ origin: 'global', profile: null }));
  await update(() => latest.setText('first attempt'));
  const first = (await update(() => latest.beginSubmission()))!;
  await update(() => latest.fail(first, 'try again'));
  await update(() => latest.setText('second attempt'));
  const second = (await update(() => latest.beginSubmission()))!;
  return { ...harness, first, second };
}

describe('useOriaCoreNewConversationDraft', () => {
  it('starts a client-only draft and accepts identity and text edits', async () => {
    const { latest, renderer } = await setup();

    await update(() => latest.start({ origin: 'project', project, profile: 'work' }));
    await update(() => {
      latest.setProject(null);
      latest.setProfile('writer');
      latest.setModelOverride({ provider: 'openai', model: 'gpt-5' });
      latest.setCapabilitySelection({ fast: true, reasoningEffort: 'medium' });
      latest.setText('hello');
    });

    expect(latest.draft).toMatchObject({
      origin: 'project',
      project: null,
      profile: 'writer',
      modelOverride: { provider: 'openai', model: 'gpt-5' },
      capabilitySelection: { fast: true, reasoningEffort: 'medium' },
      text: 'hello',
      phase: 'editing',
      error: null,
    });
    expect(latest.draft?.draftId).not.toContain('session');
    await update(() => renderer.unmount());
  });

  it('syncs the profile speed default until the composer sets its own speed', async () => {
    const { latest, renderer } = await setup();
    const profile = 'profile-speed-test';
    await update(() => latest.start({ origin: 'recent', profile }));
    try {
      await update(() => writeProfileModelSpeed(profile, true));
      expect(latest.draft?.capabilitySelection.fast).toBe(true);
      await update(() => latest.setCapabilitySelection({ fast: false, reasoningEffort: null }));
      await update(() => writeProfileModelSpeed(profile, true));
      expect(latest.draft?.capabilitySelection.fast).toBe(false);
    } finally {
      await update(() => renderer.unmount());
      localStorage.removeItem(`oria.model-speed.v1.${JSON.stringify(profile)}`);
    }
  });

  it('does not produce a submission snapshot for whitespace-only input', async () => {
    const { latest, renderer } = await setup();

    await update(() => latest.start({ origin: 'recent', profile: null }));
    await update(() => latest.setText('   '));

    expect(await update(() => latest.beginSubmission())).toBeNull();
    expect(latest.draft?.phase).toBe('editing');
    await update(() => renderer.unmount());
  });

  it('captures normalized text and an immutable attachment snapshot', async () => {
    const { latest, renderer } = await setup();
    const attachmentPaths = ['/tmp/a.txt', '/tmp/b.txt'];

    await update(() => latest.start({ origin: 'global', profile: null }));
    await update(() => latest.setText('  hello world  '));
    const snapshot = await update(() => latest.beginSubmission({ attachmentPaths }));
    attachmentPaths.push('/tmp/late.txt');

    expect(snapshot).toMatchObject({
      text: '  hello world  ',
      normalizedText: 'hello world',
      phase: 'creating',
    });
    expect(snapshot?.attachmentPaths).toEqual(['/tmp/a.txt', '/tmp/b.txt']);
    expect(Object.isFrozen(snapshot?.attachmentPaths)).toBe(true);
    expect(latest.draft?.phase).toBe('creating');
    await update(() => renderer.unmount());
  });

  it('rejects edits while creating or submitting', async () => {
    const { latest, renderer } = await setup();
    await update(() => latest.start({ origin: 'global', profile: null }));
    await update(() => latest.setText('first'));
    const snapshot = (await update(() => latest.beginSubmission()))!;

    await update(() => {
      latest.setText('second');
      latest.setProfile('work');
      latest.setCapabilitySelection({ fast: true, reasoningEffort: 'medium' });
    });
    expect(latest.draft).toMatchObject({ text: 'first', profile: null, phase: 'creating' });

    await update(() => latest.markSubmitting(snapshot));
    await update(() => latest.setText('third'));
    expect(latest.draft?.text).toBe('first');
    await update(() => renderer.unmount());
  });

  it('restores the captured identity and text after failure, then permits retry', async () => {
    const { latest, renderer } = await setup();
    await update(() => latest.start({ origin: 'project', project, profile: 'work' }));
    await update(() => latest.setText('  retry me  '));
    const snapshot = (await update(() =>
      latest.beginSubmission({ attachmentPaths: ['/tmp/a.txt'] })
    ))!;
    await update(() => latest.markSubmitting(snapshot));

    expect(await update(() => latest.fail(snapshot, 'creation failed'))).toBe(true);
    expect(latest.draft).toMatchObject({
      project,
      profile: 'work',
      text: '  retry me  ',
      phase: 'failed',
      error: 'creation failed',
    });
    await update(() => latest.setText('retry now'));
    expect(latest.draft?.text).toBe('retry now');
    await update(() => renderer.unmount());
  });

  it('commits a matching snapshot by clearing the draft', async () => {
    const { latest, renderer } = await setup();
    await update(() => latest.start({ origin: 'global', profile: null }));
    await update(() => latest.setText('commit me'));
    const snapshot = (await update(() => latest.beginSubmission()))!;

    expect(await update(() => latest.commit(snapshot))).toBe(true);
    expect(latest.draft).toBeNull();
    await update(() => renderer.unmount());
  });

  it('rejects a stale async result after a newer draft starts', async () => {
    const { latest, renderer } = await setup();
    await update(() => latest.start({ origin: 'global', profile: null }));
    await update(() => latest.setText('first'));
    const stale = (await update(() => latest.beginSubmission()))!;
    await update(() => latest.start({ origin: 'project', project, profile: 'work' }));

    expect(await update(() => latest.fail(stale, 'late failure'))).toBe(false);
    expect(await update(() => latest.commit(stale))).toBe(false);
    expect(latest.draft).toMatchObject({ origin: 'project', error: null, phase: 'editing' });
    await update(() => renderer.unmount());
  });

  it('rejects a late markSubmitting from an earlier retry attempt', async () => {
    const { latest, renderer, first, second } = await setupRetriedSubmission();

    expect(await update(() => latest.markSubmitting(first))).toBe(false);
    expect(latest.draft).toMatchObject({ text: 'second attempt', phase: 'creating' });
    expect(await update(() => latest.markSubmitting(second))).toBe(true);
    await update(() => renderer.unmount());
  });

  it('rejects a late failure from an earlier retry attempt', async () => {
    const { latest, renderer, first } = await setupRetriedSubmission();

    expect(await update(() => latest.fail(first, 'late failure'))).toBe(false);
    expect(latest.draft).toMatchObject({ text: 'second attempt', phase: 'creating', error: null });
    await update(() => renderer.unmount());
  });

  it('rejects a late commit from an earlier retry attempt', async () => {
    const { latest, renderer, first } = await setupRetriedSubmission();

    expect(await update(() => latest.commit(first))).toBe(false);
    expect(latest.draft).toMatchObject({ text: 'second attempt', phase: 'creating' });
    await update(() => renderer.unmount());
  });

  it('allows the current retry attempt to submit and commit', async () => {
    const { latest, renderer, second } = await setupRetriedSubmission();

    expect(await update(() => latest.markSubmitting(second))).toBe(true);
    expect(await update(() => latest.commit(second))).toBe(true);
    expect(latest.draft).toBeNull();
    await update(() => renderer.unmount());
  });

  it('abandons and invalidates the current draft generation', async () => {
    const { latest, renderer } = await setup();
    await update(() => latest.start({ origin: 'global', profile: null }));
    const previous = latest.draft!;
    await update(() => latest.abandon());

    expect(latest.draft).toBeNull();
    expect(latest.isCurrent(previous)).toBe(false);
    await update(() => latest.start({ origin: 'recent', profile: null }));
    expect(latest.draft?.generation).toBe(previous.generation + 2);
    await update(() => renderer.unmount());
  });
});
