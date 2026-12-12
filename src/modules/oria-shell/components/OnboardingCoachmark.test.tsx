import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FeatureFirstUseHint, FirstUseHint, OnboardingCoachmark } from './OnboardingCoachmark';
import { useAppStore } from '../../../stores/useAppStore';

afterEach(() => {
  cleanup();
  window.localStorage.removeItem('oria.feature-hints.v1');
});
it('renders a reusable dismissible hint', () => {
  const dismiss = vi.fn();
  render(
    <FirstUseHint dismissLabel="Done" onDismiss={dismiss}>
      A hint
    </FirstUseHint>
  );
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  expect(dismiss).toHaveBeenCalledOnce();
});
it('shows Workbench first-use guidance and persists dismissal', () => {
  useAppStore.getState().updateSettings({ onboardingCoachmarkDismissed: false });
  render(<OnboardingCoachmark language="zh" />);
  expect(
    screen.getByText(
      '直接输入任务即可开始：写代码、查网页、跑命令都在这里完成。右侧可随时打开文件与内置浏览器，设置里可切换任意模型。'
    )
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '知道了' }));
  expect(useAppStore.getState().settings.onboardingCoachmarkDismissed).toBe(true);
});
it('shows per-feature first-use hints once and persists dismissal per feature', () => {
  const first = render(<FeatureFirstUseHint featureId="starmap" language="zh" />);
  expect(first.container.querySelector('[data-feature-first-use-hint="starmap"]')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '知道了' }));
  expect(first.container.querySelector('[data-feature-first-use-hint="starmap"]')).toBeNull();

  const second = render(<FeatureFirstUseHint featureId="starmap" language="zh" />);
  expect(second.container.querySelector('[data-feature-first-use-hint="starmap"]')).toBeNull();

  const other = render(<FeatureFirstUseHint featureId="routing" language="en" />);
  expect(other.container.querySelector('[data-feature-first-use-hint="routing"]')).toBeTruthy();
});
