import { Component, type ReactNode } from 'react';
import './CardErrorBoundary.css';

interface Props {
  language: string;
  children: ReactNode;
  fallback?: ReactNode;
}

export class CardErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;
    const zh = this.props.language.startsWith('zh');
    return (
      <div role="alert" className="card-render-error">
        <span>{zh ? '卡片渲染异常' : 'Card failed to render'}</span>
        <button type="button" onClick={() => this.setState({ failed: false })}>
          {zh ? '重试' : 'Retry'}
        </button>
      </div>
    );
  }
}
