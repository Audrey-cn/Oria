// The main process uses the Node ws client and its upgrade options.
declare module 'ws' {
  import { EventEmitter } from 'node:events';
  export default class WebSocket extends EventEmitter {
    static readonly OPEN: number;
    readonly readyState: number;
    readonly protocol: string;
    constructor(
      url: string,
      protocols: string[],
      options: {
        headers: Record<string, string>;
        agent: false;
        maxPayload: number;
        handshakeTimeout: number;
        perMessageDeflate: boolean;
      }
    );
    send(data: string): void;
    close(): void;
    terminate(): void;
  }
}
