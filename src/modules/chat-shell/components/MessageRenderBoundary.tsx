import { Component, type ErrorInfo, type ReactNode } from 'react';
import type { AppSettings } from '../../../types';

interface MessageRenderBoundaryProps {
  children: ReactNode;
  content: string;
  language: AppSettings['language'];
}

interface MessageRenderBoundaryState {
  hasError: boolean;
}

const copy = {
  zh: {
    failed:
      '\u6d88\u606f\u6e32\u67d3\u5931\u8d25\uff0c\u5df2\u964d\u7ea7\u4e3a\u539f\u6587\u663e\u793a\u3002',
  },
  en: {
    failed: 'Message rendering failed. Showing the raw text instead.',
  },
} as const;

export class MessageRenderBoundary extends Component<
  MessageRenderBoundaryProps,
  MessageRenderBoundaryState
> {
  state: MessageRenderBoundaryState = { hasError: false };

  static getDerivedStateFromError(): MessageRenderBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[MessageRenderBoundary] message render failed', error, info.componentStack);
  }

  componentDidUpdate(previousProps: MessageRenderBoundaryProps) {
    if (previousProps.content !== this.props.content && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="rounded-lg border border-warning/25 bg-warning/10 p-3">
        <div className="mb-2 text-xs font-medium text-warning">
          {copy[this.props.language === 'zh' ? 'zh' : 'en'].failed}
        </div>
        <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap text-[13px] leading-6 text-text-200">
          {this.props.content}
        </pre>
      </div>
    );
  }
}
