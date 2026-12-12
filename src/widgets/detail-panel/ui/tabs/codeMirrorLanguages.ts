import { StreamLanguage, type StringStream } from '@codemirror/language';

type Token =
  | 'keyword'
  | 'comment'
  | 'string'
  | 'number'
  | 'bool'
  | 'null'
  | 'heading'
  | 'propertyName'
  | 'typeName'
  | 'variableName'
  | 'meta'
  | 'operator'
  | 'punctuation';

interface Mode {
  name: string;
  keywords?: string;
  types?: string;
  lineComment?: string;
  blockComments?: boolean;
  insensitive?: boolean;
  strings?: RegExp;
  special?: (stream: StringStream) => Token | null;
}

interface TokenState {
  quote: string;
  blockComment: boolean;
}

function readString(stream: StringStream, quote: string) {
  while (!stream.eol()) {
    if (stream.match(quote)) return true;
    if (stream.next() === '\\' && quote !== "'") stream.next();
  }
  return false;
}

/** Lightweight lexical highlighting for formats without a bundled CM6 parser. */
function defineMode(mode: Mode) {
  const keywords = new Set(mode.keywords?.split(' '));
  const types = new Set(mode.types?.split(' '));
  return StreamLanguage.define<TokenState>({
    name: mode.name,
    startState: () => ({ quote: '', blockComment: false }),
    languageData: {
      commentTokens: {
        line: mode.lineComment,
        block: mode.blockComments ? { open: '/*', close: '*/' } : undefined,
      },
    },
    token(stream, state): Token | null {
      if (state.blockComment || (mode.blockComments && stream.match('/*'))) {
        const end = stream.string.indexOf('*/', stream.pos);
        state.blockComment = end < 0;
        stream.pos = state.blockComment ? stream.string.length : end + 2;
        return 'comment';
      }
      if (state.quote) {
        if (readString(stream, state.quote)) state.quote = '';
        return 'string';
      }
      if (stream.eatSpace()) return null;
      if (mode.lineComment && stream.match(mode.lineComment)) {
        stream.skipToEnd();
        return 'comment';
      }
      const special = mode.special?.(stream);
      if (special) return special;
      const quote = stream.match(mode.strings ?? /^(?:"|')/);
      if (quote) {
        const delimiter = stream.current();
        const closed = readString(stream, delimiter);
        if (!closed && (delimiter.length > 1 || delimiter === '\x60')) state.quote = delimiter;
        return 'string';
      }
      if (
        stream.match(
          /^(?:0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)(?![\w])/
        )
      )
        return 'number';
      if (stream.match(/^[A-Za-z_]\w*/)) {
        const word = mode.insensitive ? stream.current().toLowerCase() : stream.current();
        if (keywords.has(word)) return 'keyword';
        if (types.has(word)) return 'typeName';
        if (word === 'true' || word === 'false') return 'bool';
        if (word === 'null' || word === 'nil' || word === 'nullptr') return 'null';
        return 'variableName';
      }
      if (stream.eatWhile(/[=+\-*/!%<>|^&~?:]/)) return 'operator';
      if (stream.eat(/[()[\]{},.;]/)) return 'punctuation';
      stream.next();
      return null;
    },
  });
}

const shell = defineMode({
  name: 'shell',
  lineComment: '#',
  keywords:
    'if then else elif fi for in do done while until case esac function select time coproc return exit break continue export local readonly declare unset source set trap printf echo test',
  strings: /^(?:"|'|\x60)/,
  special: (stream) => {
    if (stream.match(/^\$(?:\{[^}]*\}|[A-Za-z_]\w*|[\d#?*@!$-])/)) return 'propertyName';
    if (stream.match(/^[A-Za-z_]\w*(?==)/)) return 'propertyName';
    return null;
  },
});

const yaml = defineMode({
  name: 'yaml',
  lineComment: '#',
  insensitive: true,
  special: (stream) => {
    if (stream.match(/^(?:---|\.\.\.)(?=\s*$)/)) return 'meta';
    if (stream.match(/^(?:&|\*|!)[\w.-]+/)) return 'typeName';
    if (stream.match(/^(?:"[^"]*"|'[^']*'|[\w.-]+(?: [\w.-]+)*)(?=:\s|:$)/)) return 'propertyName';
    return null;
  },
});

const toml = defineMode({
  name: 'toml',
  lineComment: '#',
  strings: /^(?:"""|'''|"|')/,
  special: (stream) => {
    if (stream.match(/^\[\[?[\w."' -]+\]\]?/)) return 'heading';
    if (stream.match(/^(?:"[^"]*"|'[^']*'|[\w-]+)(?=\s*[.=])/)) return 'propertyName';
    return null;
  },
});

const sql = defineMode({
  name: 'sql',
  lineComment: '--',
  blockComments: true,
  insensitive: true,
  keywords:
    'select from where insert into update delete values create alter drop table index view as join left right inner outer cross full on group having order by asc desc limit offset distinct union all intersect except with recursive case when then else end and or not is in exists between like ilike escape set returning begin commit rollback primary foreign key references constraint default unique check grant revoke over partition window',
  types:
    'int integer bigint smallint varchar char text numeric decimal real float double boolean date time timestamp interval json jsonb uuid blob',
  special: (stream) => {
    if (stream.match(/^(?:"(?:[^"]|"")*"|\x60[^\x60]*\x60)/)) return 'propertyName';
    return null;
  },
});

const go = defineMode({
  name: 'go',
  lineComment: '//',
  blockComments: true,
  strings: /^(?:"|'|\x60)/,
  keywords:
    'package import const var type struct interface func go defer chan select range map if else for switch case default return break continue goto fallthrough',
  types:
    'bool byte rune int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 uintptr float32 float64 complex64 complex128 string error any comparable',
});

const rust = defineMode({
  name: 'rust',
  lineComment: '//',
  blockComments: true,
  keywords:
    'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while',
  types:
    'bool char str i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 String Option Result Vec',
  special: (stream) => (stream.match(/^'[A-Za-z_]\w*(?![\w'])/) ? 'typeName' : null),
});

const java = defineMode({
  name: 'java',
  lineComment: '//',
  blockComments: true,
  strings: /^(?:"""|"|')/,
  keywords:
    'package import public private protected static final class interface enum record extends implements new this super abstract void throws throw try catch finally synchronized volatile transient if else for while do switch case default break continue return assert instanceof sealed permits yield var',
  types: 'byte short int long float double boolean char String Object Void',
});

const kotlin = defineMode({
  name: 'kotlin',
  lineComment: '//',
  blockComments: true,
  strings: /^(?:"""|"|')/,
  keywords:
    'package import fun val var class interface object companion data enum sealed open override abstract private public protected internal suspend inline reified init constructor typealias by if else when for while do try catch finally throw return break continue in is as this super',
  types: 'Byte Short Int Long Float Double Boolean Char String Unit Any Nothing',
});

const swift = defineMode({
  name: 'swift',
  lineComment: '//',
  blockComments: true,
  strings: /^(?:"""|"|')/,
  keywords:
    'import let var func class struct enum protocol extension actor associatedtype typealias case default if else guard switch for while repeat in break continue return throw throws rethrows try catch do defer public private fileprivate internal open static self Self super init deinit async await some any as is where',
  types: 'Int UInt Float Double Bool String Character Void AnyObject',
});

const cpp = defineMode({
  name: 'cpp',
  lineComment: '//',
  blockComments: true,
  keywords:
    'auto break case const constexpr continue default do else enum extern for goto if inline register return sizeof static struct switch typedef union volatile while alignas alignof restrict _Atomic _Generic class namespace template typename public private protected virtual override friend new delete using throw try catch operator explicit mutable concept requires noexcept decltype this static_cast dynamic_cast',
  types: 'bool char double float int long short signed unsigned void wchar_t size_t',
  special: (stream) => (stream.match(/^#\s*[A-Za-z_]\w*/) ? 'meta' : null),
});

const dockerfile = defineMode({
  name: 'dockerfile',
  lineComment: '#',
  special: (stream) => {
    const directive =
      /^(?:from|run|cmd|label|maintainer|expose|env|add|copy|entrypoint|volume|user|workdir|arg|onbuild|stopsignal|healthcheck|shell)\b/i;
    if (!stream.string.slice(0, stream.pos).trim() && stream.match(directive)) return 'keyword';
    if (stream.match(/^(?:as)\b/i)) return 'keyword';
    if (stream.match(/^\$(?:\{[^}]*\}|[A-Za-z_]\w*)/)) return 'propertyName';
    return null;
  },
});

const modes = new Map([
  ['sh', shell],
  ['shell', shell],
  ['bash', shell],
  ['zsh', shell],
  ['yaml', yaml],
  ['yml', yaml],
  ['toml', toml],
  ['sql', sql],
  ['go', go],
  ['golang', go],
  ['rs', rust],
  ['rust', rust],
  ['java', java],
  ['kt', kotlin],
  ['kts', kotlin],
  ['kotlin', kotlin],
  ['swift', swift],
  ['c', cpp],
  ['cpp', cpp],
  ['c++', cpp],
  ['cc', cpp],
  ['cxx', cpp],
  ['h', cpp],
  ['hpp', cpp],
  ['hh', cpp],
  ['hxx', cpp],
  ['dockerfile', dockerfile],
]);

export function streamLanguageForFile(fileOrLanguage: string) {
  const name = fileOrLanguage.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
  if (/^(?:dockerfile|containerfile)(?:\.|$)|\.dockerfile$/.test(name)) return dockerfile;
  return modes.get(name.split('.').at(-1) ?? '');
}
