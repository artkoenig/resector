// Markdown link targets the terminal can open.
import { describe, expect, test } from 'bun:test';
import { fileLinks } from './links';

describe('fileLinks', () => {
  test('a relative path becomes a file URL under the root', () => {
    expect(fileLinks('see [main](src/main.ts)', '/p')).toBe('see [main](file:///p/src/main.ts)');
  });

  test('a line number or anchor after the path is dropped', () => {
    expect(fileLinks('[a](src/a.ts:42) [b](b.ts:3:7) [c](docs/c.md#part)', '/p')).toBe('[a](file:///p/src/a.ts) [b](file:///p/b.ts) [c](file:///p/docs/c.md)');
  });

  test('an absolute path, angle brackets and a title', () => {
    expect(fileLinks('[a](/etc/hosts "hosts") [b](<my file.md>)', '/p')).toBe('[a](file:///etc/hosts "hosts") [b](file:///p/my%20file.md)');
  });

  test('a path under the home folder starts there', () => {
    expect(fileLinks('[x](~/s/a/x.md)', '/p', () => false, '/home/me')).toBe('[x](file:///home/me/s/a/x.md)');
  });

  test('URLs with a scheme stay', () => {
    const text = '[a](https://x.org) [b](mailto:a@b.c) [c](file:///x)';
    expect(fileLinks(text, '/p')).toBe(text);
  });

  test('an in-page anchor becomes its label', () => {
    expect(fileLinks('go to [Setup](#setup).', '/p')).toBe('go to Setup.');
  });

  test('links in code stay as written', () => {
    const text = '`[a](b.ts)`\n```\n[c](d.ts)\n```';
    expect(fileLinks(text, '/p', () => true)).toBe(text);
  });

  test('inline code naming an existing file becomes a link to it', () => {
    const exists = (path: string) => path === '/p/guidelines/from-requirements.md' || path === '/p/src/a.ts';
    expect(fileLinks('see `guidelines/from-requirements.md` and `src/a.ts:42`', '/p', exists)).toBe(
      'see [`guidelines/from-requirements.md`](file:///p/guidelines/from-requirements.md) and [`src/a.ts:42`](file:///p/src/a.ts)',
    );
  });

  test('inline code that is no existing file stays', () => {
    const text = '`guidelines/missing.md` `skill.files` `bun test` `x`';
    expect(fileLinks(text, '/p', () => false)).toBe(text);
  });
});
