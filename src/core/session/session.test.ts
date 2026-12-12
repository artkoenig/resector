import { expect, test } from 'bun:test';
import type { SessionEvent } from '../log/events';
import { TOOLS } from '../tools/catalog';
import { skillsNote, type Skill } from '../skills/skills';
import { checkoutOf, inWorktree, newSession, openingBlocks, skillsUpdate, summarize } from './session';

const start = newSession('qwen', 'You are an agent.');
const user = (id: number, content: string): SessionEvent => ({ type: 'BlockAdded', id, kind: 'User', origin: 'user', content });

test('a new session holds its Model Profile, the System prompt and the Tools Block', () => {
  expect(start).toEqual([
    { type: 'SessionCreated', profile: 'qwen', protocol: 'native' },
    { type: 'BlockAdded', id: 1, kind: 'System', origin: 'config', content: 'You are an agent.' },
    { type: 'BlockAdded', id: 2, kind: 'Tools', origin: 'config', content: TOOLS },
  ]);
  expect(summarize(start)).toEqual({ title: '(new session)', renamed: false, profile: 'qwen', blocks: 2, tokens: null });
});

test('the title is the first line of the first User message, shortened', () => {
  const long = 'x'.repeat(70);
  expect(summarize([...start, user(2, '  \n  Fix the build \nplease'), user(3, 'other')]).title).toBe('Fix the build');
  expect(summarize([...start, user(2, ' \n ')]).title).toBe('(new session)');
  expect(summarize([...start, user(2, long)]).title).toBe('x'.repeat(59) + '…');
  expect(summarize([...start, user(2, 'x'.repeat(60))]).title).toBe('x'.repeat(60));
});

test('a session rename wins; an empty one resets to the first User message', () => {
  const renamed: SessionEvent[] = [...start, user(2, 'hi'), { type: 'SessionRenamed', title: 'greeting' }, { type: 'Rename', id: 2, title: 'block title' }];
  expect(summarize(renamed)).toMatchObject({ title: 'greeting', renamed: true });
  expect(summarize([...renamed, { type: 'SessionRenamed', title: '' }])).toMatchObject({ title: 'hi', renamed: false });
});

test('the summary counts the Context blocks and takes the tokens of the last request', () => {
  const events: SessionEvent[] = [
    ...start,
    user(2, 'a'),
    { type: 'RequestSent', hash: 'h1', tokens: 20 },
    { type: 'BlockAdded', id: 3, kind: 'Assistant', origin: 'model', content: 'b' },
    { type: 'Remove', id: 2 },
    { type: 'RequestSent', hash: 'h2', tokens: 14 },
    { type: 'ProfileFallback', profile: 'gemma' },
  ];
  expect(summarize(events)).toEqual({ title: 'a', renamed: false, profile: 'gemma', blocks: 2, tokens: 14 });
});

test('a new session starts with the environment Note and the project instructions right after the Tools Block', () => {
  const events = newSession('qwen', 'sys', { environment: 'cwd: /p', instructions: [{ file: 'AGENTS.md', content: '# Rules\n' }] });
  expect(events.slice(3)).toEqual([
    { type: 'BlockAdded', id: 3, kind: 'Note', origin: 'environment', content: 'cwd: /p' },
    { type: 'BlockAdded', id: 4, kind: 'Note', origin: 'file', file: 'AGENTS.md', content: '[AGENTS.md]\n# Rules\n' },
  ]);
  expect(summarize(events).blocks).toBe(4);
  expect(newSession('qwen', 'sys', { environment: 'cwd: /p', instructions: [] })).toHaveLength(4);
});

test('the blocks a session starts with are those newSession added, not file references added later', () => {
  const events: SessionEvent[] = [
    ...newSession('qwen', 'sys', { environment: 'cwd: /p', instructions: [{ file: 'AGENTS.md', content: '# Rules\n' }] }),
    { type: 'FileReferenced', id: 5, file: 'a.txt' },
    user(6, 'hi'),
  ];
  expect([...openingBlocks(events)]).toEqual([1, 2, 3, 4]);
  expect([...openingBlocks([...newSession('qwen', 'sys'), user(3, 'hi'), user(4, 'again')])]).toEqual([1, 2]);
  expect([...openingBlocks(newSession('qwen', 'sys'))]).toEqual([1, 2]);
});

test('a session runs in its worktree after the last switch on; a new one in the project', () => {
  const events = newSession('p', 'sys');
  expect(inWorktree(events)).toBe(false);
  expect(inWorktree([...events, { type: 'WorktreeSet', on: true }, { type: 'SessionRenamed', title: 't' }])).toBe(true);
  expect(inWorktree([...events, { type: 'WorktreeSet', on: true }, { type: 'WorktreeSet', on: false }])).toBe(false);
});

test('a session records the checkout it started in; older logs have none', () => {
  const events = newSession('p', 'sys', { checkout: '/repo/sub' });
  expect(events[0]).toEqual({ type: 'SessionCreated', profile: 'p', protocol: 'native', checkout: '/repo/sub' });
  expect(checkoutOf(events)).toBe('/repo/sub');
  expect(checkoutOf(newSession('p', 'sys'))).toBeUndefined();
  expect(checkoutOf([user(3, 'hi'), ...events])).toBe('/repo/sub');
  expect(checkoutOf([])).toBeUndefined();
});

test('a resumed session gets a new Skills note only when the skills changed or it has none', () => {
  const skill = (description: string): Skill => ({ name: 'a', description, file: '~/s/a/SKILL.md', body: '', requires: [], files: [] });
  const events = newSession('p', 'system', { skills: [skill('old')] });
  expect(skillsUpdate(events, [skill('old')])).toBeNull();
  expect(skillsUpdate(events, [])).toBeNull();
  expect(skillsUpdate(events, [skill('new')])).toEqual({ type: 'BlockAdded', id: 4, kind: 'Note', origin: 'skill', content: skillsNote([skill('new')]) });
  expect(skillsUpdate(newSession('p', 'system'), [skill('old')])).toMatchObject({ origin: 'skill', content: skillsNote([skill('old')]) });
  // The last Skills note counts, not the blocks added since.
  const later: SessionEvent[] = [...events, { type: 'BlockAdded', id: 4, kind: 'User', origin: 'user', content: skillsNote([skill('new')]) }];
  expect(skillsUpdate(later, [skill('old')])).toBeNull();
  expect(events.at(-1)).toMatchObject({ kind: 'Note', origin: 'skill' });
});

test('without the skill tool a session gets no Skills note, new or resumed', () => {
  const skill: Skill = { name: 'a', description: 'd', file: '~/s/a/SKILL.md', body: '', requires: [], files: [] };
  expect(newSession('p', 'system', { tools: ['bash'], skills: [skill] }).some(e => e.type === 'BlockAdded' && e.origin === 'skill')).toBe(false);
  expect(newSession('p', 'system', { tools: [], skills: [skill] }).some(e => e.type === 'BlockAdded' && e.origin === 'skill')).toBe(false);
  expect(newSession('p', 'system', { tools: ['skill'], skills: [skill] }).at(-1)).toMatchObject({ origin: 'skill' });
  expect(skillsUpdate(newSession('p', 'system', { tools: ['bash'] }), [skill])).toBeNull();
});

test('a resumed session whose Skills note was removed gets a new one', () => {
  const skill = (description: string): Skill => ({ name: 'a', description, file: '~/s/a/SKILL.md', body: '', requires: [], files: [] });
  const events: SessionEvent[] = [...newSession('p', 'system', { skills: [skill('old')] }), { type: 'Remove', id: 3, by: 'user' }];
  expect(skillsUpdate(events, [skill('old')])).toEqual({ type: 'BlockAdded', id: 4, kind: 'Note', origin: 'skill', content: skillsNote([skill('old')]) });
  // A loaded skill's Note is not a Skills note.
  const loaded: SessionEvent[] = [...events, { type: 'SkillLoaded', id: 4, name: 'a', file: '~/s/a/SKILL.md', content: skillsNote([skill('old')]) }];
  expect(skillsUpdate(loaded, [skill('old')])).toMatchObject({ id: 5, origin: 'skill' });
});
