export function isClosedMermaidFence(source: string): boolean {
  const opening = /^ {0,3}(`{3,}|~{3,})[ \t]*mermaid(?:[ \t][^\n]*)?\r?\n/.exec(source);
  const closing = /\n {0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(source);
  return Boolean(
    opening && closing && opening[1][0] === closing[1][0] && closing[1].length >= opening[1].length
  );
}
