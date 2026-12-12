declare module '@novnc/novnc' {
  export default class RFB {
    constructor(
      target: HTMLElement,
      url: string,
      options: { credentials: { username?: string; password?: string } }
    );
    viewOnly: boolean;
    scaleViewport: boolean;
    resizeSession: boolean;
    focusOnClick: boolean;
    focus(): void;
    sendCredentials(credentials: { username?: string; password?: string }): void;
    disconnect(): void;
    sendCtrlAltDel(): void;
    addEventListener(type: string, listener: (event: Event) => void): void;
    removeEventListener(type: string, listener: (event: Event) => void): void;
  }
}
