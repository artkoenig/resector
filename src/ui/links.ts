// Markdown link targets the terminal can open: a path becomes a file:// URL, an in-page anchor plain text.
// The terminal hands a link's target to the system as it is; a relative path or `#anchor` fails there (macOS: error -50).
// Inline code naming an existing file becomes a link too: otherwise the terminal guesses one (`a/b.md` as http://b.md).
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Fenced code and inline code stay as written; links elsewhere: [label](target "title") or [label](<target>).
const CODE_OR_LINK = /(^```[\s\S]*?^```[ \t]*$|`[^`\n]*`)|(!?\[[^\]\n]*\])\((<[^>\n]*>|[^)\s]*)((?:\s+"[^"\n]*")?)\)/gm;
// A scheme (https:, mailto:, file:), not a path with a line number (src/a.ts:42).
const SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d)/i;
// Inline code that may be a path: a file name with an extension or a path with a slash, optionally a line number.
const PATH_LIKE = /^`((?:[\w.~@+-]*\/)*[\w.@+-]*\w\.\w+|(?:[\w.~@+-]+\/)+[\w.@+-]*)(?::\d+(?::\d+)?)?`$/;

export function fileLinks(markdown: string, root: string, exists: (path: string) => boolean = existsSync, home = homedir()): string {
  if (!markdown.includes('](') && !markdown.includes('`')) return markdown;
  // A skill names its files under the home folder as `~/…`.
  const full = (path: string) => (path.startsWith('~/') ? join(home, path.slice(2)) : isAbsolute(path) ? path : resolve(root, path));
  const url = (path: string) => pathToFileURL(full(path)).href;
  // Inline code naming an existing file links to it; fenced code stays.
  const codeLink = (code: string) => {
    const path = PATH_LIKE.exec(code)?.[1];
    return path && exists(full(path)) ? `[${code}](${url(path)})` : code;
  };
  const link = (whole: string, label: string, target: string, title: string) => {
    const bare = target.startsWith('<') ? target.slice(1, -1) : target;
    if (!bare || SCHEME.test(bare)) return whole;
    if (bare.startsWith('#')) return label.startsWith('!') ? whole : label.slice(1, -1);
    return `${label}(${url(decode(bare.replace(/#.*$/, '').replace(/:\d+(?::\d+)?$/, '')))}${title})`;
  };
  return markdown.replace(CODE_OR_LINK, (whole, code: string | undefined, label: string, target: string, title: string) =>
    code === undefined ? link(whole, label, target, title) : codeLink(code),
  );
}

function decode(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
