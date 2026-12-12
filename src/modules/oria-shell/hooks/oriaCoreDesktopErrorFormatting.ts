import {
  formatOriaCoreComposerError,
  isDiagnosticErrorText,
} from '../../../shared/lib/oria-core/composer-errors';
import { formatGatewayTurnError } from '../../../shared/lib/oria-core/gatewayTurnErrors';
import type { OriaCoreChatProjection } from '../model/types';

const RUNTIME_ERROR_ENVELOPE =
  /^(?:Error invoking remote method 'oria-engine:|Error occurred in handler for 'oria-engine:|OriaCoreJsonRpcError:)/;

/** Runtime errors use CLI recovery instructions; the desktop owns their presentation. */
export function formatOriaCoreDesktopError(message: string, language: string): string {
  // Match only an entire runtime response. A model error quoted in Markdown,
  // a pasted transcript, or a partial result must keep its original content.
  const inner = message.replace(
    /^(?:Error (?:invoking remote method|occurred in handler for) 'oria-engine:[^'\n]+': (?:Error: )?)?(?:OriaCoreJsonRpcError: )?/u,
    ''
  );
  const gateway = formatGatewayTurnError(inner, language);
  if (gateway) return gateway;
  const unavailable = inner.match(
    /^Model ['"‘“]([^'"’”\r\n]+)['"’”] (?:isn['’]t|is not) available(?: on [^\r\n]+?\. Pick a different model with \/model \(or `?(?:oria-core|hermes) model`? in a terminal\)\.(?: If you typed the name yourself it may be missing its vendor prefix — did you mean '[^'\r\n]+'\?)?(?:(?: |\r?\n\r?\n)Provider said: [^\n\r]+)?|\.?)$/iu
  );
  const missing =
    /^(?:HTTP 404: )?Model (?:not exist|does not exist|not found)\.?$/iu.test(inner) ||
    Boolean(unavailable && /\bModel (?:not exist|does not exist|not found)\b/iu.test(inner));
  if (
    !unavailable &&
    !missing &&
    !/^Choose with (?:oria-core|hermes) model in a terminal$/iu.test(inner)
  ) {
    return RUNTIME_ERROR_ENVELOPE.test(message)
      ? formatOriaCoreComposerError(message, language)
      : message;
  }
  const candidate = unavailable?.[1];
  const name = candidate && !isDiagnosticErrorText(candidate) ? candidate : undefined;
  if (language === 'zh') {
    return `${name ? `模型 '${name}'` : '当前模型'} 当前不可用${missing ? '（服务端返回不存在）' : ''}，请在下方输入框的模型选择器中切换可用模型后重试。`;
  }
  return `${name ? `Model '${name}' is` : 'The current model is'} unavailable${missing ? ' (the server could not find it)' : ''}. Choose an available model in the model selector below the conversation, then retry.`;
}

/** Apply at the public projection boundary so live, cached and paginated history agree. */
export function formatOriaCoreChatProjectionErrors(
  projection: OriaCoreChatProjection,
  language: string
): OriaCoreChatProjection {
  const formatSegments = (segments: OriaCoreChatProjection['turnSegments'] | undefined) => {
    if (!segments) return segments;
    let changed = false;
    const formatted = segments.map((segment) => {
      if (segment.kind !== 'text') return segment;
      const text = formatOriaCoreDesktopError(segment.text, language);
      if (text === segment.text) return segment;
      changed = true;
      return { ...segment, text };
    });
    return changed ? formatted : segments;
  };
  let changed = false;
  const messages = projection.messages.map((message) => {
    if (message.role !== 'assistant' && message.role !== 'system') return message;
    const content = formatOriaCoreDesktopError(message.content, language);
    const turnSegments = formatSegments(message.turnSegments);
    if (content === message.content && turnSegments === message.turnSegments) return message;
    changed = true;
    return { ...message, content, ...(turnSegments ? { turnSegments } : {}) };
  });
  const streamingText = formatOriaCoreDesktopError(projection.streamingText, language);
  const turnSegments = formatSegments(projection.turnSegments);
  return changed ||
    streamingText !== projection.streamingText ||
    turnSegments !== projection.turnSegments
    ? {
        ...projection,
        messages,
        streamingText,
        turnSegments: turnSegments ?? projection.turnSegments,
      }
    : projection;
}
