import { expect, test } from 'bun:test';
import { occurrences } from './find';

test('every occurrence of the term, block by block in order, each with its offset', () => {
  const texts = [{ id: 3, text: 'a cat and a cat' }, { id: 5, text: 'dog' }, { id: 8, text: 'cat' }];
  expect(occurrences(texts, 'cat')).toEqual([{ id: 3, at: 2 }, { id: 3, at: 12 }, { id: 8, at: 0 }]);
});

test('smart case: a lower-case term ignores case, one with a capital letter does not', () => {
  const texts = [{ id: 1, text: 'Error error ERROR' }];
  expect(occurrences(texts, 'error').map(o => o.at)).toEqual([0, 6, 12]);
  expect(occurrences(texts, 'Error').map(o => o.at)).toEqual([0]);
});

test('an empty term finds nothing; occurrences do not overlap, as highlighted', () => {
  expect(occurrences([{ id: 1, text: 'abc' }], '')).toEqual([]);
  expect(occurrences([{ id: 1, text: 'aaa' }], 'aa').map(o => o.at)).toEqual([0]);
});

test('the term is plain text, not a pattern', () => {
  expect(occurrences([{ id: 1, text: 'a.b axb' }], 'a.b').map(o => o.at)).toEqual([0]);
});
