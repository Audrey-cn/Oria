import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, expect, it, vi } from 'vitest';
import { OriaRecoveryInstances } from '../../src/features/oria-engine-recovery';
const id = '12345678-1234-4123-8123-123456789abc';
let renderer: RenderedTree;
afterEach(() => {
  act(() => renderer?.unmount());
});
it('requires explicit confirmation and sends only UUID; supports cancellation and original home', async () => {
  const initialize = vi.fn(async () => ({ ok: true, restartRequired: true }));
  const status = vi.fn(async () => ({
    instances: [
      { id, original: false, active: false },
      { id: '00000000-0000-4000-8000-000000000000', original: true, active: true },
    ],
  }));
  Object.assign(window, { electronAPI: { oriaCoreInitialization: { initialize, status } } });
  await act(async () => {
    renderer = create(<OriaRecoveryInstances language="zh" />);
  });
  const button = (text: string) =>
    renderer.root.findAllByType('button').find((b) => b.children.join('').includes(text))!;
  expect(JSON.stringify(renderer.toJSON())).toContain('原实例');
  await act(async () => button('切换到恢复副本').props.onClick());
  expect(initialize).not.toHaveBeenCalled();
  await act(async () => button('取消').props.onClick());
  expect(initialize).not.toHaveBeenCalled();
  await act(async () => button('切换到恢复副本').props.onClick());
  await act(async () => button('确认切换并重启').props.onClick());
  expect(initialize).toHaveBeenCalledWith({ mode: 'switch', instanceId: id });
  expect(JSON.stringify(renderer.toJSON())).toContain('正在重启');
});
it('shows load errors and failed switches without claiming success', async () => {
  const status = vi
    .fn()
    .mockRejectedValueOnce(new Error('private path'))
    .mockResolvedValue({ instances: [{ id, original: false, active: false }] });
  Object.assign(window, {
    electronAPI: {
      oriaCoreInitialization: {
        status,
        initialize: vi.fn(async () => ({ ok: false, error: '切换失败' })),
      },
    },
  });
  await act(async () => {
    renderer = create(<OriaRecoveryInstances language="zh" />);
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('无法读取');
  expect(JSON.stringify(renderer.toJSON())).not.toContain('private path');
  const button = (text: string) =>
    renderer.root.findAllByType('button').find((b) => b.children.join('').includes(text))!;
  await act(async () => button('刷新实例列表').props.onClick());
  await act(async () => button('切换到恢复副本').props.onClick());
  await act(async () => button('确认切换并重启').props.onClick());
  expect(JSON.stringify(renderer.toJSON())).toContain('切换失败');
  expect(JSON.stringify(renderer.toJSON())).not.toContain('正在重启');
  expect(button('切换到恢复副本').props.disabled).toBe(false);
});
it('renders English recovery copy, confirmation and coded failure with no Chinese', async () => {
  Object.assign(window, {
    electronAPI: {
      oriaCoreInitialization: {
        status: vi.fn(async () => ({ instances: [{ id, original: false, active: false }] })),
        initialize: vi.fn(async () => ({ ok: false, code: 'BUSY', error: '导入正在进行中。' })),
      },
    },
  });
  await act(async () => {
    renderer = create(<OriaRecoveryInstances language="en" />);
  });
  const button = (label: string) =>
    renderer.root.findAllByType('button').find((b) => b.children.join('').includes(label))!;
  expect(JSON.stringify(renderer.toJSON())).toContain('Recovery instances');
  expect(JSON.stringify(renderer.toJSON())).toContain('No recovery copies yet');
  await act(async () => button('Switch to recovery copy').props.onClick());
  expect(JSON.stringify(renderer.toJSON())).toContain('Confirm instance switch');
  await act(async () => button('Confirm switch and restart').props.onClick());
  expect(JSON.stringify(renderer.toJSON())).toContain('Import is in progress.');
  expect(JSON.stringify(renderer.toJSON())).not.toMatch(/[\u3400-\u9fff]/);
});
it('renders English load failures and success messages', async () => {
  const status = vi
    .fn()
    .mockRejectedValueOnce(new Error('private path'))
    .mockResolvedValue({ instances: [{ id, original: true, active: false }] });
  Object.assign(window, {
    electronAPI: {
      oriaCoreInitialization: {
        status,
        initialize: vi.fn(async () => ({ ok: true })),
      },
    },
  });
  await act(async () => {
    renderer = create(<OriaRecoveryInstances language="en" />);
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('Could not load recovery instances');
  const button = (label: string) =>
    renderer.root.findAllByType('button').find((b) => b.children.join('').includes(label))!;
  await act(async () => button('Refresh instances').props.onClick());
  await act(async () => button('Switch to original instance').props.onClick());
  await act(async () => button('Confirm switch and restart').props.onClick());
  expect(JSON.stringify(renderer.toJSON())).toContain('Restarting Oria');
  expect(JSON.stringify(renderer.toJSON())).not.toMatch(/[\u3400-\u9fff]/);
});
