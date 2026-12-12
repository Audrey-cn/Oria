declare namespace Electron {
  interface WebviewTag extends HTMLElement {
    src: string;
    canGoBack(): boolean;
    canGoForward(): boolean;
    goBack(): void;
    goForward(): void;
    reload(): void;
    stop(): void;
    addEventListener(event: 'did-navigate', listener: (e: DidNavigateEvent) => void): void;
    addEventListener(
      event: 'page-title-updated',
      listener: (e: PageTitleUpdatedEvent) => void
    ): void;
    addEventListener(event: string, listener: (e: Event) => void): void;
    removeEventListener(event: 'did-navigate', listener: (e: DidNavigateEvent) => void): void;
    removeEventListener(
      event: 'page-title-updated',
      listener: (e: PageTitleUpdatedEvent) => void
    ): void;
    removeEventListener(event: string, listener: (e: Event) => void): void;
  }

  interface DidNavigateEvent {
    url: string;
  }

  interface PageTitleUpdatedEvent {
    title: string;
  }
}
