// Markdown link targets the terminal can open: a path becomes a file:// URL, an in-page anchor plain text.
// The terminal hands a link's target to the system as it is; a relative path or `#anchor` fails there (macOS: error -50).
import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Fenced code and inline code stay as written; links elsewhere: [label](target "title") or [label](<target>).
const CODE_OR_LINK = /(^```[\s\S]*?^```[ \t]*$|`[^`\n]*`)|(!?\[[^\]\n]*\])\((<[^>\n]*>|[^)\s]*)((?:\s+"[^"\n]*")?)\)/gm;
// A scheme (https:, mailto:, file:), not a path with a line number (src/a.ts:42).
const SCHEME = /^[a-z][a-z0-9+.-]*:(?!\d)/i;

export function fileLinks(markdown: string, root: string): string {
  if (!markdown.includes('](')) return markdown;
  return markdown.replace(CODE_OR_LINK, (whole, code: string | undefined, label: string, target: string, title: string) => {
    if (code !== undefined) return whole;
    const bare = target.startsWith('<') ? target.slice(1, -1) : target;
    if (!bare || SCHEME.test(bare)) return whole;
    if (bare.startsWith('#')) return label.startsWith('!') ? whole : label.slice(1, -1);
    const path = decode(bare.replace(/#.*$/, '').replace(/:\d+(?::\d+)?$/, ''));
    return `${label}(${pathToFileURL(isAbsolute(path) ? path : resolve(root, path)).href}${title})`;
  });
}

function decode(path: string) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
