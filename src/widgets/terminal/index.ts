export { TerminalView, synchronizeTerminalSize } from './ui/TerminalView';
export {
  makeTerminalReader,
  readActiveTerminal,
  readTerminal,
  readTerminalSelection,
  registerTerminalReader,
  setActiveTerminalReader,
  type TerminalReadOptions,
  type TerminalReadResult,
} from './model/terminal-buffer-reader';
export { captureTerminalDiagnostic, detectLatestTerminalError } from './model/terminal-diagnostic';
export {
  parseFileLinkMatch,
  resolveFilePath,
  type FileLinkMatch,
  type TerminalFileLinkOptions,
} from './lib/terminalFileLinks';
export { shellProgram, hasControlCharacter, quotePathForShell } from './lib/terminalDropQuote';
