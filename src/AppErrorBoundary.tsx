import { Component, type ErrorInfo, type ReactNode } from 'react';
import { getBrowserLocale } from './shared/i18n/types';
import {
  installRendererDiagnostics,
  reportRendererFailure,
} from './shared/lib/rendererDiagnostics';

interface AppErrorBoundaryProps {
  children: ReactNode;
  getLanguage?: () => string;
}

// The stylesheet itself may have failed to load. Keep this path independent
// of the workbench bundle, its providers, translations and design system CSS.
export function RendererFailure({
  startup = false,
  language = getBrowserLocale(),
  onRetry,
}: {
  startup?: boolean;
  language?: string;
  onRetry?: () => void;
}) {
  const zh = language === 'zh';
  const title = startup
    ? zh
      ? '未能打开 Oria'
      : 'Oria couldn’t start'
    : zh
      ? '当前界面无法显示'
      : 'This view couldn’t be displayed';
  const guidance = startup
    ? zh
      ? '请重新加载。如果仍然无法打开，请退出并重新启动 Oria。'
      : 'Reload the window. If it still won’t open, quit and restart Oria.'
    : zh
      ? '请先重试。重新加载窗口可能会丢失未保存的内容。'
      : 'Try again first. Reloading the window may discard unsaved changes.';
  const button = {
    padding: '0.5rem 0.875rem',
    borderRadius: 'var(--oria-card-radius-control, 0.375rem)',
    cursor: 'pointer',
    font: 'inherit',
    border: '1px solid var(--oria-border-subtle, ButtonBorder)',
  };
  return (
    <main
      style={{
        position: 'fixed',
        inset: 0,
        display: 'grid',
        placeItems: 'center',
        overflow: 'auto',
        padding: '1.5rem',
        background: 'var(--oria-surface-canvas, Canvas)',
        color: 'var(--oria-text-primary, CanvasText)',
        font: '14px/1.6 var(--oria-font-sans, system-ui)',
      }}
    >
      <section role="alert" style={{ maxWidth: '28rem' }}>
        <h1 style={{ fontSize: '1.125rem', fontWeight: 600 }}>{title}</h1>
        <p style={{ margin: '0.5rem 0 1rem' }}>{guidance}</p>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
          {onRetry && (
            <button
              type="button"
              style={{
                ...button,
                background: 'var(--oria-accent, ButtonFace)',
                color: 'var(--oria-accent-fg, ButtonText)',
              }}
              onClick={onRetry}
            >
              {zh ? '重试' : 'Try again'}
            </button>
          )}
          <button
            type="button"
            style={{
              ...button,
              background: 'var(--oria-surface-card, ButtonFace)',
              color: 'var(--oria-text-primary, ButtonText)',
            }}
            onClick={() => window.location.reload()}
          >
            {zh ? '重新加载' : 'Reload window'}
          </button>
        </div>
      </section>
    </main>
  );
}

export class AppErrorBoundary extends Component<AppErrorBoundaryProps, { failed: boolean }> {
  state = { failed: false };
  private unsubscribe?: () => void;

  componentDidMount() {
    this.unsubscribe = installRendererDiagnostics();
  }

  componentWillUnmount() {
    this.unsubscribe?.();
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[AppErrorBoundary] render failed', error, info.componentStack);
    reportRendererFailure('render', error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <RendererFailure
        language={this.props.getLanguage?.()}
        onRetry={() => this.setState({ failed: false })}
      />
    );
  }
}
