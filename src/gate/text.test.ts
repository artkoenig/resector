// Tests of the Gate's texts.
import { expect, test } from 'bun:test';
import { backgroundText } from './text';

test('what runs in the background: Subagents and other Background Processes, nothing while none runs', () => {
  expect(backgroundText({ subagents: 0, processes: 0 })).toBeNull();
  expect(backgroundText({ subagents: 1, processes: 0 })).toBe('▶ 1 subagent');
  expect(backgroundText({ subagents: 2, processes: 3 })).toBe('▶ 2 subagents · 3 background');
  expect(backgroundText({ subagents: 0, processes: 1 })).toBe('▶ 1 background');
});
