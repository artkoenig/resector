// Find (f): the term typed, its occurrences in the blocks the Gate shows, the one the selection is on.
// UI state like the Kind Filters: changes nothing about the Context, not logged.
import { createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js';
import { occurrences, type Occurrence } from '../core/find/find';
import type { Screen } from './screen';

// The search waits for typing to stop (ms).
export const FIND_DELAY = 200;

export type Find = ReturnType<typeof createFind>;

export function createFind(gate: Screen) {
  const [open, setOpen] = createSignal(false);
  const [term, setTerm] = createSignal('');
  // The term searched: the one typed, once typing stops.
  const [query, setQuery] = createSignal('');
  // The last term stays until the first key typed replaces it.
  let fresh = false;
  // The block selected when Find opened: the first occurrence from there on.
  let origin = 0;
  const [current, setCurrent] = createSignal(-1);

  // Removed blocks are not searched; live rows are, as they stream.
  const texts = createMemo(() => {
    const content = new Map<number, { text: string; kind: Parameters<Screen['passes']>[1] }>();
    for (const b of gate.reviewed()) if (!b.removed) content.set(b.id, { text: b.content, kind: b.kind });
    for (const l of gate.live()) content.set(l.id, { text: l.content, kind: l.kind });
    return gate.rows().flatMap(id => {
      const c = content.get(id);
      return c ? [{ id, text: c.text, shown: gate.passes(id, c.kind) }] : [];
    });
  });
  const all = createMemo(() => (open() ? occurrences(texts(), query()) : []));
  // Only shown blocks are jumped to; the others are counted apart.
  const found = createMemo(() => {
    const shown = new Set(texts().filter(t => t.shown).map(t => t.id));
    return all().filter(o => shown.has(o.id));
  });
  const hidden = () => all().length - found().length;

  const jump = (i: number) => {
    const list = found();
    if (!list.length) return setCurrent(-1);
    const at = (i + list.length) % list.length;
    setCurrent(at);
    gate.reselect(list[at]!.id);
  };
  // A new term: the first occurrence in the block selected at opening or after it, else from the top.
  createEffect(on(query, () => {
    if (!open()) return;
    const order = gate.rows();
    const from = order.indexOf(origin);
    const i = found().findIndex(o => order.indexOf(o.id) >= from);
    jump(i < 0 ? 0 : i);
  }, { defer: true }));
  // Blocks coming or going keep the place in range, without jumping.
  createEffect(on(found, list => current() >= list.length && setCurrent(list.length - 1), { defer: true }));

  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const type = (value: string) => {
    const typed = fresh ? (value.length > term().length ? value.slice(term().length) : '') : value;
    fresh = false;
    setTerm(typed);
    clearTimeout(timer);
    timer = setTimeout(() => setQuery(typed), FIND_DELAY);
  };

  return {
    open, term, type, found, hidden,
    current: (): Occurrence | undefined => found()[current()],
    start: () => {
      origin = gate.selected();
      fresh = term() !== '';
      setCurrent(-1);
      setQuery('');
      setOpen(true);
      if (term()) setQuery(term());
    },
    close: () => {
      clearTimeout(timer);
      setOpen(false);
    },
    next: () => jump(current() + 1),
    previous: () => jump(current() - 1),
    // The counter: which occurrence of how many, and those in hidden blocks.
    counter: () => {
      if (!query()) return '';
      const place = found().length ? `${current() + 1}/${found().length}` : 'no match';
      return hidden() ? `${place} · ${hidden()} hidden` : place;
    },
  };
}
