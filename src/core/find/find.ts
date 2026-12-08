// Find: where a term occurs in the texts the user reads, block by block, plain text with smart case.
export type Occurrence = { id: number; at: number };

// A term with a capital letter matches case; an all lower-case one ignores it.
export const matchesCase = (term: string) => term !== term.toLowerCase();

export function occurrences(texts: readonly { id: number; text: string }[], term: string): Occurrence[] {
  if (!term) return [];
  const exact = matchesCase(term);
  const needle = exact ? term : term.toLowerCase();
  return texts.flatMap(({ id, text }) => {
    const haystack = exact ? text : text.toLowerCase();
    const found: Occurrence[] = [];
    for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) found.push({ id, at });
    return found;
  });
}
