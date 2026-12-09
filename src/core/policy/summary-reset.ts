// The built-in Context Policy summary-reset (ADR 0001): an intro at the front tells the model what is coming. Once the
// work since the last reset takes half the room the kept blocks leave, the results of the newest Tool Calls are replaced by an error
// asking the model for a summary between <summary> tags. Once the model wrote one, it alone stays, as a Note led by a handover: everything before it
// goes but the System, Tools Block, the intro, the project's Notes and the Skills; the Context is sent on at once. The request
// asked for the summary goes without thinking: the model would draft the summary there first, twice the room.
// A policy runs before a request, after the calls ran: the error says the call ran, its output is withheld.
import instruction from './summary-reset-instruction.md' with { type: 'text' };
import type { PolicyBlock, PolicyContext, PolicyOperation } from './policy';

const ERROR_FROM = 1 / 2;
// From the first opening tag to the last closing one: a summary may quote the tags (from this very file, say).
const SUMMARY = /<summary>([\s\S]*)<\/summary>/;

export const ERROR = instruction.trimEnd();
// Right after the System and Tools Block, from the first request on: the model knows the rules before it needs them.
export const INTRO =
  'How this session works: your context is limited. Once your work since the start (or since the last summary) takes half of the room left, every tool call fails with an error saying the context is full; the command still runs, but its output is withheld. Then write a summary of the session between <summary> and </summary>, as the error describes. Only that summary is kept: everything else (the user\'s messages, files and images they reference, images you attached, your tool calls, their results, your answers) is deleted, and the session continues from the summary alone.';
// Before the summary in its Note: the model reads it as a user message, so it is told this is its own work.
export const HANDOVER =
  'Continuation of the session with the following summary of your own earlier work; everything before it was deleted. Continue from it, do not redo what is done. Trust it: the files are as it describes them, so do not read again what it covers; its Patches are planned against them: apply them as they are, reading first only where its Next steps say so.';

export const description = 'errors tool calls once the work takes ½ of the room left, keeps only the summary the model writes';

export default function summaryReset(context: PolicyContext): PolicyOperation[] {
  const intro = introduced(context.blocks);
  if (intro.length) return intro;
  const reset = resetTo(context.blocks);
  return reset.length ? reset : errored(context);
}

// The intro after the System and Tools Block, once.
function introduced(blocks: PolicyBlock[]): PolicyOperation[] {
  if (blocks.some(isIntro)) return [];
  const front = blocks.findLast(b => b.kind === 'System' || b.kind === 'Tools');
  return front ? [{ op: 'note', after: front.id, content: INTRO }] : [];
}

// The newest summary of the model, without its tags (only markers for the policy), as the handover Note: the one
// there is overwritten, else a new one in its place. Every other block before it removed; then sent on, the summary
// ended the tool loop and the user need not ask to go on.
function resetTo(blocks: PolicyBlock[]): PolicyOperation[] {
  const answer = blocks.findLast((b, i) => b.kind === 'Assistant' && (SUMMARY.test(b.content) || answersError(blocks, i)));
  if (!answer) return [];
  const content = `${HANDOVER}\n\n${(SUMMARY.exec(answer.content)?.[1] ?? answer.content).trim()}`;
  const handover = blocks.find(isHandover);
  // A Tool Pair goes with its Tool Call.
  const before = blocks.filter(b => b !== handover && blocks.indexOf(b) < blocks.indexOf(answer) && removable(b) && b.kind !== 'Tool Result' && !b.background?.running);
  return [
    handover ? { op: 'edit', id: handover.id, content } : { op: 'note', after: answer.id, content },
    ...[...before, answer].map(b => ({ op: 'remove' as const, id: b.id })),
    { op: 'send' },
  ];
}

// Once the work since the last reset takes half the room the kept blocks (System, Tools Block, Notes, the summary)
// leave, the results of the newest calls (since the last answer) become the error, and that request goes without
// thinking. Half the room, not half the window: a growing summary would push the error past the window's end.
function errored({ window, used, blocks }: PolicyContext): PolicyOperation[] {
  const handover = blocks.findIndex(isHandover);
  const kept = blocks.slice(0, handover + 1).reduce((sum, b) => sum + b.tokens, 0);
  if (used - kept < (window - kept) * ERROR_FROM) return [];
  const since = blocks.findLastIndex(b => b.kind !== 'Tool Call' && b.kind !== 'Tool Result');
  // A Question's answers are the user's, not a tool's.
  // A Tool Result whose Background Process runs is untouchable: it stays as it is.
  const runs = (b: PolicyBlock) => blocks.find(c => c.id === b.pair)!.background?.running === true;
  const results = blocks.slice(since + 1).filter(b => b.kind === 'Tool Result' && b.origin !== 'user' && !runs(b));
  if (!results.length) return [];
  return [
    ...results.filter(b => b.content !== ERROR).map(b => ({ op: 'edit' as const, id: b.id, content: ERROR })),
    { op: 'thinking', mode: 'off' },
  ];
}

// An answer to the error is the summary even without its tags: models drop them, and else the tool loop ends with it.
// One with an opening tag only was cut off: no summary yet.
function answersError(blocks: PolicyBlock[], i: number): boolean {
  const before = blocks.slice(0, i).findLast(b => b.kind !== 'Thinking');
  return before?.kind === 'Tool Result' && before.content === ERROR && !blocks[i]!.content.includes('<summary>') && blocks[i]!.content.trim() !== '';
}

const isIntro = (b: PolicyBlock) => b.origin === 'policy' && b.content === INTRO;
const isHandover = (b: PolicyBlock) => b.kind === 'Note' && b.origin === 'policy' && b.content.startsWith(HANDOVER);
// The System, Tools Block, the intro, the Notes to keep (the summary does not repeat them) and a Tool Call awaiting
// approval stay; so does a Tool Pair whose Background Process runs, in its place.
const removable = (b: PolicyBlock) => b.kind !== 'System' && b.kind !== 'Tools' && !b.pending && !b.keep && !isIntro(b);
