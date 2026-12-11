// The prompt band's meta line (what Enter does, or the Compaction's effect) and the status line of the step under way.
import { Match, Show, Switch } from 'solid-js';
import type { Compaction, Status, Streaming } from '../gate';
import type { Screen } from './screen';
import { count, formatTokens, rateText } from '../gate/text';
import { ACCENT, KIND_COLOR, MUTED, TONE } from './theme';

export type Mode = 'context' | 'input' | 'find';

// Meta line of the prompt band: what Enter does with the draft.
export function PromptMeta(props: { mode: Mode }) {
  return (
    <Switch>
      <Match when={props.mode === 'input'}>
        <span style={{ fg: KIND_COLOR.User }}>User</span>
        <span style={{ fg: MUTED }}>  adds a block and sends the Context · @path[:a-b] adds a file</span>
      </Match>
      <Match when={props.mode === 'find'}>
        <span style={{ fg: ACCENT }}>Find</span>
        <span style={{ fg: MUTED }}>  jumps to the blocks shown that contain the term · a capital letter matches case</span>
      </Match>
    </Switch>
  );
}

// Compaction: the header while writing the instruction, the proposal's effect while it is reviewed.
export function CompactionMeta(props: { gate: Screen; compaction: Compaction }) {
  const c = () => props.compaction;
  const tokens = (t: number | null) => (t === null ? '…' : formatTokens(t));
  const fits = () => c().request === null || c().request! < c().backend.window;
  const request = () =>
    fits() ? `request ${tokens(c().request)} / ${formatTokens(c().backend.window)}` : `request ${tokens(c().request)} ≥ window ${formatTokens(c().backend.window)} – does not fit`;
  const review = () => props.gate.review();
  return (
    <Show
      when={c().phase === 'instruction'}
      fallback={
        <span style={{ fg: review()?.cold ? TONE.warn : MUTED }}>{c().phase === 'running' ? `compacting with ${c().profile} …` : (review()?.cache ?? 'counting …')}</span>
      }
    >
      <span style={{ fg: ACCENT }}>{`◇ Compact ${count(c().sources.length, 'block')} (${tokens(props.gate.sourceTokens())} tok)`}</span>
      <span style={{ fg: MUTED }}>{` · ${c().profile} · `}</span>
      <span style={{ fg: fits() ? MUTED : TONE.error }}>{request()}</span>
    </Show>
  );
}

// Status line: a running command, policy or Compaction, the streaming answer (both with the row's spinner), else the last action.
export function statusOf(gate: Screen, spin: string): Status | null {
  // Esc pressed once: the loop stops after this step.
  const stop = (step: string) => (gate.stopping() ? ` · stops after this ${step}` : '');
  const r = gate.running();
  if (r) return { text: `${spin} call running · ${Math.round((Date.now() - r.started) / 1000)}s / ${r.timeout}s${stop('call')}`, tone: 'warn' };
  if (gate.policing()) return { text: `${spin} policy ${gate.policing()} running${stop('answer')}`, tone: 'warn' };
  if (gate.compacting()?.phase === 'running') return { text: `${spin} compacting with ${gate.compacting()!.profile}`, tone: 'warn' };
  const s = gate.streaming();
  if (s) return { text: `${spin} model is ${streamingText(s)}${stop('answer')}`, tone: 'warn' };
  // The answer's speed only once nothing runs in the background: the footer counts what does instead.
  const done = gate.status();
  const { subagents, processes } = gate.runningInBackground();
  return done?.speed && !subagents && !processes ? { ...done, text: `${done.text} · ${done.speed}` } : done;
}

// What the streaming model does, with its speed once tokens come.
function streamingText(s: Streaming): string {
  const doing = s.thinking && !s.text ? 'thinking' : 'responding';
  const speed = s.first === null ? null : speedOf(s.first, s.tokens);
  return speed ? `${doing} · ${speed}` : doing;
}

// The speed shown changes once a second, not with every token or spinner frame.
let shown: { first: number; second: number; text: string | null } | null = null;
function speedOf(first: number, tokens: number): string | null {
  const ms = Date.now() - first;
  const second = Math.floor(ms / 1000);
  if (shown?.first !== first || shown.second !== second || shown.text === null) shown = { first, second, text: rateText(tokens, ms) };
  return shown.text;
}
