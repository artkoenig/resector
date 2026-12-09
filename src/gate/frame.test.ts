import { expect, test } from 'bun:test';
import { perFrame } from './frame';

test('updates scheduled within a frame are applied once, after it', async () => {
  let applied = 0;
  const frame = perFrame(() => applied++, 5);
  frame.schedule();
  frame.schedule();
  frame.schedule();
  expect(applied).toBe(0);
  await Bun.sleep(20);
  expect(applied).toBe(1);
  frame.schedule();
  await Bun.sleep(20);
  expect(applied).toBe(2);
});

test('flush applies what is pending at once, and nothing when nothing is', async () => {
  let applied = 0;
  const frame = perFrame(() => applied++, 5);
  frame.flush();
  expect(applied).toBe(0);
  frame.schedule();
  frame.flush();
  expect(applied).toBe(1);
  await Bun.sleep(20);
  expect(applied).toBe(1);
});
