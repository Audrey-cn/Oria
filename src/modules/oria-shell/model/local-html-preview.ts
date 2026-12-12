import { composeHtmlPreviewDocument } from '../../../shared/utils';

export const ORIA_CORE_LOCAL_HTML_CONSOLE_MESSAGE = 'oria-core-local-html-console';

/** Inject before user scripts while retaining the shared sandbox preview's offline CSP. */
export function composeOriaCoreLocalHtmlDocument(content: string, channel: string): string {
  const document = composeHtmlPreviewDocument(content);
  // The shared fragment shell adds lines before the original source. Full documents
  // only receive inline head tags, so their line numbers remain unchanged.
  const sourceIndex = document.indexOf(content);
  const lineOffset =
    sourceIndex < 0 ? 0 : (document.slice(0, sourceIndex).match(/\n/g)?.length ?? 0);
  const encodedChannel = JSON.stringify(channel).replace(/</g, '\\u003c');
  const bridge = `(()=>{const channel=${encodedChannel};const offset=${lineOffset};const stringify=value=>{try{return typeof value==='string'?value:value instanceof Error?(value.stack||value.message):JSON.stringify(value)??String(value)}catch{return String(value)}};const report=(message,line=0)=>{parent.postMessage({type:'${ORIA_CORE_LOCAL_HTML_CONSOLE_MESSAGE}',channel,message:String(message).slice(0,4000),line:line?Math.max(1,line-offset):0},'*')};const original=window.console.error.bind(window.console);window.console.error=(...args)=>{report(args.map(stringify).join(' '));original(...args)};window.addEventListener('error',event=>{if(event.message)report(event.message,event.lineno);else if(event.target&&event.target!==window)report('Resource failed to load: '+(event.target.src||event.target.href||event.target.tagName||'unknown'))},true);window.addEventListener('unhandledrejection',event=>report('Unhandled promise rejection: '+stringify(event.reason)));})();`;
  // No line breaks: insertion must not move source locations in full documents.
  const script = `<script data-oria-core-local-html-bridge="${channel.replace(/[&"<>]/g, '')}">${bridge}</script>`;
  return document.replace(/(<meta http-equiv="Content-Security-Policy"[^>]*>)/i, `$1${script}`);
}
