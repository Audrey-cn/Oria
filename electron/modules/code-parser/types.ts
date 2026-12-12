export type SupportedLanguage =
  | 'js'
  | 'jsx'
  | 'ts'
  | 'tsx'
  | 'py'
  | 'rs'
  | 'go'
  | 'c'
  | 'cpp'
  | 'cs'
  | 'rb'
  | 'java'
  | 'php'
  | 'swift'
  | 'kt';

export interface CodeDefinition {
  name: string;
  filePath: string;
  startLine: number;
  endLine: number;
  type: string;
}

export interface ParseResult {
  filePath: string;
  definitions: CodeDefinition[];
}
