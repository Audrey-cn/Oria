import { Component, type ErrorInfo, type ReactNode } from 'react';
import Button from './Button';
import { ErrorState } from './ErrorState';
import { i18n } from '../i18n';
import { formatOriaCoreComposerError } from '../lib/oria-core/composer-errors';

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
  onError?: (error: Error, info: ErrorInfo) => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary] caught error', error, info.componentStack);
    this.props.onError?.(error, info);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.fallback) {
      return this.props.fallback;
    }

    return (
      <ErrorState
        compact
        title={i18n.t('errorBoundary.title')}
        description={
          this.state.error?.message
            ? formatOriaCoreComposerError(this.state.error.message, i18n.getLocale())
            : i18n.t('errorBoundary.unknownError')
        }
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => this.setState({ hasError: false, error: null })}
          >
            {i18n.t('settings.oriaCoreInit.retry')}
          </Button>
        }
      />
    );
  }
}
