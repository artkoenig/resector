// UI tests: Find (s) – jump to the blocks whose text contains a term.
import { expect, test } from 'bun:test';
import { frameMatching } from '../../test/frames';
import { escape, press, previewed, start, ui, useHarness, withUsers, write, toggle } from './app.harness';

useHarness();

const find = async (term: string) => {
  await press('s');
  await ui.mockInput.typeText(term);
};

test('s finds the term once typing stops: the first occurrence from the selected block on, the count; enter and shift+enter step through, wrapping', async () => {
  const { events } = await withUsers('zebra one', 'two', 'zebra three');
  const before = events().length;
  await find('zebra');
  let frame = await frameMatching(ui, f => f.includes('2/2'));
  expect(frame).toContain('find > zebra');
  expect(previewed(frame)).toBe('zebra three');
  ui.mockInput.pressEnter();
  frame = await frameMatching(ui, f => f.includes('1/2'));
  expect(previewed(frame)).toBe('zebra one');
  ui.mockInput.pressEnter({ shift: true });
  frame = await frameMatching(ui, f => f.includes('2/2'));
  expect(previewed(frame)).toBe('zebra three');
  ui.mockInput.pressEnter({ shift: true });
  frame = await frameMatching(ui, f => f.includes('1/2'));
  expect(previewed(frame)).toBe('zebra one');
  await escape();
  frame = await frameMatching(ui, f => !f.includes('find >'));
  expect(previewed(frame)).toBe('zebra one');
  expect(events().length).toBe(before);
});

test('a term found nowhere: no match, the selection stays', async () => {
  await withUsers('one', 'two');
  await find('zebra');
  const frame = await frameMatching(ui, f => f.includes('no match'));
  expect(previewed(frame)).toBe('two');
});

test('occurrences in blocks a Kind Filter hides are counted apart, never jumped to', async () => {
  await withUsers('zebra one', 'two');
  await toggle('/filter user');
  await frameMatching(ui, f => f.includes('hidden: user'));
  await find('zebra');
  await frameMatching(ui, f => f.includes('no match · 1 hidden'));
});

test('removed blocks are not searched', async () => {
  await withUsers('zebra one', 'zebra two');
  await press('d');
  await frameMatching(ui, f => f.includes('removed'));
  await find('zebra');
  await frameMatching(ui, f => f.includes('1/1'));
});

test('f again starts with the last term; typing replaces it', async () => {
  await withUsers('zebra one', 'lion two');
  await find('zebra');
  await frameMatching(ui, f => f.includes('1/1'));
  await escape();
  await frameMatching(ui, f => !f.includes('find >'));
  await press('s');
  await frameMatching(ui, f => f.includes('find > zebra'));
  await ui.mockInput.typeText('lion');
  const frame = await frameMatching(ui, f => previewed(f) === 'lion two');
  expect(frame).toContain('find > lion');
  expect(frame).toContain('1/1');
});

test('occurrences in one block: enter scrolls the preview to the next one', async () => {
  const long = ['zebra start', ...Array.from({ length: 30 }, (_, i) => `line ${i}`), 'zebra end'].join('\n');
  await start({ users: ['one', long] });
  for (let i = 0; i < 3; i++) await press('down');
  await frameMatching(ui, f => previewed(f) === 'zebra start');
  await find('zebra');
  let frame = await frameMatching(ui, f => f.includes('1/2'));
  expect(previewed(frame)).toBe('zebra start');
  ui.mockInput.pressEnter();
  frame = await frameMatching(ui, f => f.includes('2/2'));
  expect(frame).toContain('zebra end');
});
