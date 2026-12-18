import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { RpeProposalReview, RpeRuleSharing } from '../../electron/shared/rpe-workflow';
import { useRpeProposalReviews } from '../../src/modules/oria-shell/components/RpeProposalReviews';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const receipt: RpeProposalReview = {
  id: 'review',
  title: 'Verified delivery',
  summary: 'Ready',
  content: 'Done',
  status: 'applied',
  state: 'succeeded',
  operationId: 'delivery',
  runId: 'first-run',
  digest: 'digest',
  generation: 1,
  confirmationId: 'confirmed',
  errors: [],
  canShareRule: true,
};

const ana = { profile: 'profile-ana', name: 'Ana', token: 'a'.repeat(64) };
const ben = { profile: 'profile-ben', name: 'Ben', token: 'b'.repeat(64) };
const catalog: RpeRuleSharing = {
  sharedWith: null,
  recipients: [ana, ben],
  revision: 'c'.repeat(64),
  rule: 'json.normalize · pretty',
};

function Reviews({
  session = 'first',
  language = 'zh',
}: {
  session?: string;
  language?: 'zh' | 'en';
}) {
  return useRpeProposalReviews(session, language);
}

function install(review = receipt) {
  const workflow = {
    listReviews: vi.fn().mockResolvedValue([review]),
    getRuleSharing: vi.fn().mockResolvedValue(catalog),
    setRuleSharing: vi.fn().mockResolvedValue(true),
    confirmTask: vi.fn(),
    executeOperation: vi.fn(),
  };
  vi.stubGlobal('electronAPI', { rpeWorkflow: workflow });
  return workflow;
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const choose = (name: string) => {
  const option = screen.getByRole('option', { name }) as HTMLOptionElement;
  fireEvent.change(screen.getByRole('combobox'), { target: { value: option.value } });
};

it.each(['unverified', 'disabled', 'no-run', 'no-read', 'no-write'])(
  'hides sharing when the receipt or API is ineligible (%s)',
  async (reason) => {
    const workflow = install({
      ...receipt,
      state: reason === 'unverified' ? 'unknown' : 'succeeded',
      canShareRule: reason !== 'disabled',
      runId: reason === 'no-run' ? null : 'first-run',
    });
    if (reason === 'no-read') Reflect.deleteProperty(workflow, 'getRuleSharing');
    if (reason === 'no-write') Reflect.deleteProperty(workflow, 'setRuleSharing');
    render(<Reviews />);
    await screen.findByRole('button', { name: '检查回执' });
    expect(screen.queryByRole('button', { name: /分享/ })).toBeNull();
  }
);

it('requires explicit selection and save, allows cancel, then replaces or revokes a single grant', async () => {
  const api = install();
  const { container } = render(<Reviews />);
  const share = await screen.findByRole('button', { name: '分享规则' });
  expect(api.getRuleSharing).not.toHaveBeenCalled();
  fireEvent.click(share);
  await screen.findByRole('combobox', { name: '分享给伙伴' });
  expect(api.getRuleSharing).toHaveBeenCalledExactlyOnceWith(receipt.operationId);
  expect(button('保存分享').disabled).toBe(true);
  expect(screen.getByText('JSON 格式化 · 缩进换行')).toBeTruthy();
  expect(screen.getByText(/同一项目.*沿用分享的规则/)).toBeTruthy();
  expect(screen.getByText(/撤回规则.*90 天/)).toBeTruthy();
  expect(screen.queryByRole('textbox')).toBeNull();
  choose('Ben');
  for (const secret of [ben.profile, ana.profile, ben.token, ana.token, catalog.revision]) {
    expect(container.innerHTML).not.toContain(secret);
  }
  fireEvent.click(button('取消'));
  expect(api.setRuleSharing).not.toHaveBeenCalled();
  fireEvent.click(button('分享规则'));
  await screen.findByRole('combobox');
  expect(button('保存分享').disabled).toBe(true);
  choose('Ben');
  api.listReviews.mockResolvedValue([{ ...receipt, sharedRule: true }]);
  fireEvent.click(button('保存分享'));
  await screen.findByText('已分享规则');

  const second = { ...catalog, sharedWith: ben.profile, revision: 'd'.repeat(64) };
  api.getRuleSharing.mockResolvedValue(second);
  fireEvent.click(button('管理分享'));
  await screen.findByDisplayValue('Ben');
  expect(button('保存分享').disabled).toBe(true);
  choose('Ana');
  expect(screen.getByText(/当前分享给 Ben/)).toBeTruthy();
  fireEvent.click(button('保存分享'));
  await screen.findByText('已分享规则');

  const third = { ...catalog, sharedWith: ana.profile, revision: 'e'.repeat(64) };
  api.getRuleSharing.mockResolvedValue(third);
  api.listReviews.mockResolvedValue([receipt]);
  fireEvent.click(button('管理分享'));
  await screen.findByDisplayValue('Ana');
  await waitFor(() => expect(button('停止分享').disabled).toBe(false));
  fireEvent.click(button('停止分享'));
  await screen.findByText('已停止分享');
  expect(button('分享规则')).toBeTruthy();
  expect(api.setRuleSharing.mock.calls).toEqual([
    [{ operationId: receipt.operationId, revision: catalog.revision, recipientToken: ben.token }],
    [{ operationId: receipt.operationId, revision: second.revision, recipientToken: ana.token }],
    [{ operationId: receipt.operationId, revision: third.revision, recipientToken: null }],
  ]);
  expect(api.confirmTask).not.toHaveBeenCalled();
  expect(api.executeOperation).not.toHaveBeenCalled();
});

it.each([ana.profile, null])(
  'allows stopping a saved grant with missing recipient %s and no catalog entries',
  async (sharedWith) => {
    const api = install({ ...receipt, sharedRule: true });
    api.getRuleSharing.mockResolvedValue({
      ...catalog,
      sharedWith,
      recipients: [],
      rule: 'tabular.filter · runner = …',
    });
    const { container } = render(<Reviews language="en" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Manage sharing' }));
    await screen.findByText(/Partner unavailable/);
    expect(container.innerHTML).not.toContain(ana.profile);
    expect(screen.getByText(/Filter by runner = …/)).toBeTruthy();
    expect(screen.getByText(/row values.*use the shared rule.*same project/)).toBeTruthy();
    expect(button('Save sharing').disabled).toBe(true);
    expect(button('Reload')).toBeTruthy();
    fireEvent.click(button('Stop sharing'));
    expect(api.setRuleSharing).toHaveBeenCalledExactlyOnceWith({
      operationId: receipt.operationId,
      revision: catalog.revision,
      recipientToken: null,
    });
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
  }
);

it('does not offer ambiguous names and still allows a uniquely named partner', async () => {
  const api = install();
  const namesake = { profile: 'another', name: 'Ana', token: '0'.repeat(64) };
  api.getRuleSharing.mockResolvedValue({ ...catalog, recipients: [ana, namesake, ben] });
  render(<Reviews language="en" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Share rule' }));
  await screen.findByText(/duplicate names/);
  expect(screen.queryByRole('option', { name: 'Ana' })).toBeNull();
  expect(button('Reload')).toBeTruthy();
  choose('Ben');
  expect(button('Save sharing').disabled).toBe(false);
  expect(api.setRuleSharing).not.toHaveBeenCalled();
});

it('preserves a failed selection across reloads and never rebinds it by name, profile or position', async () => {
  const api = install();
  const updatedBen = { ...ben, token: 'e'.repeat(64) };
  const updated = { ...catalog, revision: 'f'.repeat(64), recipients: [updatedBen, ana] };
  api.getRuleSharing
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(catalog)
    .mockRejectedValueOnce(Error(ben.token))
    .mockResolvedValue(updated);
  api.setRuleSharing.mockResolvedValueOnce(false).mockRejectedValueOnce(Error(ben.token));
  render(<Reviews language="en" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Share rule' }));
  await screen.findByRole('alert');
  fireEvent.click(button('Reload'));
  await screen.findByRole('combobox');
  choose('Ben');
  fireEvent.click(button('Save sharing'));
  await screen.findByRole('alert');
  expect(screen.getByDisplayValue('Ben')).toBeTruthy();
  fireEvent.click(button('Reload'));
  await screen.findByRole('alert');
  expect(screen.getByDisplayValue('Ben')).toBeTruthy();
  expect(button('Save sharing').disabled).toBe(true);
  fireEvent.click(button('Reload'));
  await screen.findByDisplayValue('Ben (unavailable)');
  expect(button('Save sharing').disabled).toBe(true);
  choose('Ben');
  fireEvent.click(button('Save sharing'));
  await screen.findByRole('alert');
  expect(screen.queryByText(ben.token)).toBeNull();
  expect(screen.getByDisplayValue('Ben')).toBeTruthy();
  fireEvent.click(button('Save sharing'));
  await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
  const fresh = {
    operationId: receipt.operationId,
    recipientToken: updatedBen.token,
    revision: updated.revision,
  };
  expect(api.setRuleSharing.mock.calls).toEqual([
    [{ ...fresh, recipientToken: ben.token, revision: catalog.revision }],
    [fresh],
    [fresh],
  ]);
});

it.each(['session', 'run', 'cancel'])(
  'discards delayed catalog data after a %s change',
  async (change) => {
    let resolve!: (value: RpeRuleSharing) => void;
    const pending = new Promise<RpeRuleSharing>((done) => {
      resolve = done;
    });
    let changed!: (session: string) => void;
    const api = install();
    Object.assign(api, {
      onReviewsChanged: (callback: typeof changed) => {
        changed = callback;
      },
    });
    api.getRuleSharing.mockReturnValueOnce(pending).mockResolvedValue({
      ...catalog,
      recipients: [ben],
      rule: 'tabular.deduplicate · sku + region',
    });
    const view = render(<Reviews />);
    fireEvent.click(await screen.findByRole('button', { name: '分享规则' }));
    if (change === 'session') view.rerender(<Reviews session="second" />);
    else if (change === 'cancel') fireEvent.click(button('取消'));
    else {
      api.listReviews.mockResolvedValue([{ ...receipt, runId: 'new-run' }]);
      act(() => changed('first'));
    }
    fireEvent.click(await screen.findByRole('button', { name: '分享规则' }));
    await screen.findByText(/CSV 去重.*sku \+ region/);
    choose('Ben');
    await act(async () => {
      resolve(catalog);
      await pending;
    });
    expect(screen.getByDisplayValue('Ben')).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Ana' })).toBeNull();
    expect(api.setRuleSharing).not.toHaveBeenCalled();
  }
);

it('locks pending writes and never applies an old save response to the next session', async () => {
  let finish!: (saved: boolean) => void;
  const pending = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  const api = install({ ...receipt, canWithdrawRule: true });
  Object.assign(api, { withdrawRule: vi.fn() });
  api.setRuleSharing.mockReturnValueOnce(pending);
  const view = render(<Reviews />);
  fireEvent.click(await screen.findByRole('button', { name: '分享规则' }));
  await screen.findByRole('combobox');
  choose('Ana');
  fireEvent.click(button('保存分享'));
  expect(button('保存分享').disabled).toBe(true);
  expect(button('取消').disabled).toBe(true);
  expect(button('不再沿用这次规则').disabled).toBe(true);
  fireEvent.click(button('保存分享'));
  expect(api.setRuleSharing).toHaveBeenCalledTimes(1);
  view.rerender(<Reviews session="second" />);
  fireEvent.click(await screen.findByRole('button', { name: '分享规则' }));
  await screen.findByRole('combobox');
  choose('Ben');
  await act(async () => {
    finish(true);
    await pending;
  });
  expect(screen.getByDisplayValue('Ben')).toBeTruthy();
  expect(api.listReviews).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('已分享规则')).toBeNull();
});

it('offers recovery without choosing a default when the project has no partners', async () => {
  const api = install();
  api.getRuleSharing.mockResolvedValueOnce({
    ...catalog,
    rule: 'json.normalize · minify',
    recipients: [],
  });
  render(<Reviews language="en" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Share rule' }));
  await screen.findByText(/No partners available/);
  expect(screen.getByText('JSON · Minify')).toBeTruthy();
  expect(button('Save sharing').disabled).toBe(true);
  fireEvent.click(button('Reload'));
  await screen.findByRole('option', { name: 'Ana' });
  expect(button('Save sharing').disabled).toBe(true);
  expect(api.setRuleSharing).not.toHaveBeenCalled();
});

it('labels partners with their local sidebar names while saving only the reviewed token', async () => {
  const { saveBotAppearance } = await import('../../src/shared/lib/botAppearance');
  const api = install();
  saveBotAppearance(ana.profile, { displayName: '值班小书' });
  try {
    render(<Reviews />);
    fireEvent.click(await screen.findByRole('button', { name: '分享规则' }));
    await screen.findByRole('option', { name: '值班小书' });
    choose('值班小书');
    fireEvent.click(button('保存分享'));
    await screen.findByText('已分享规则');
    expect(api.setRuleSharing).toHaveBeenCalledWith({
      operationId: receipt.operationId,
      revision: catalog.revision,
      recipientToken: ana.token,
    });
  } finally {
    saveBotAppearance(ana.profile, { displayName: undefined });
  }
});
