// Sending the Context: whether it may go, reading its references, the count right before, and the streaming answer.
import { createMemo } from 'solid-js';
import * as ops from '../core/context/operations';
import { fold, type Block } from '../core/log/fold';
import { readReferences } from '../core/notes/files';
import type { Policy } from '../core/policy/policy';
import { inlineImages, renderNative } from '../core/render/native';
import { openingBlocks } from '../core/session/session';
import type { ChatResult } from '../core/tools/answer';
import { errorText, formatTokens, generationRate, speedText } from './text';
import { perFrame } from './frame';
import type { BackgroundSlice } from './background';
import type { GitSlice } from './git';
import { same, type Kernel } from './kernel';
import type { PolicySlice } from './policy';
import { APPROVE, QUESTION_HINT, type ToolLoop } from './tool-loop';
import type { Policies, Project, Status, Streaming, View } from './types';

// The last block: a User message, a Tool Result, a Note or an Image (e.g. an @path reference) asks for an answer,
// not the Notes a new session starts with (environment, project instructions).
function asksForAnswer(blocks: Block[], opening: Set<number>): boolean {
  const last = blocks.findLast(b => !opening.has(b.id))?.kind;
  return last === 'User' || last === 'Tool Result' || last === 'Note' || last === 'Image';
}

// mayRequest: whether another request may go (a Headless Run's turns).
export function createSend(k: Kernel, sel: View, deps: { loop: ToolLoop; policy: PolicySlice; git: GitSlice; project: Project; policies: Policies; mayRequest: () => boolean; summing: () => boolean; background: BackgroundSlice }) {
  const { context, events, nextId, append, setStatus, backend, streaming, setStreaming, split } = k;
  const { follow, setSelected } = sel;
  const { loop } = deps;

  // Messages right after the last answer; a Context changed since then may be sent again as is.
  const lastAnswer = createMemo(() => {
    const last = events().findLastIndex(e => e.type === 'ResponseReceived');
    return last < 0 ? null : renderNative(fold(events().slice(0, last + 1)));
  });

  // On send: the references are read into snapshots, a missing file aborts; the environment is refreshed, Background
  // Processes that ended are told.
  function prepare(): boolean {
    const read = readReferences(context(), deps.project.read, deps.project.images);
    if ('error' in read) {
      setSelected(read.id);
      setStatus({ text: `${read.error} – sending aborted`, tone: 'error' });
      return false;
    }
    read.events.forEach(append);
    deps.git.refresh();
    deps.background.addExitNotes();
    return true;
  }

  // Why the Context cannot be sent now, or null: calls await approval, or the model has answered
  // and nothing changed since.
  function unsendable(): Status | null {
    const pending = ops.nextCall(context());
    if (pending) {
      sel.release();
      setSelected(pending.id);
      return { text: pending.tool === 'question' ? QUESTION_HINT : `Tool Calls await approval – ${APPROVE} on the ? approve row`, tone: 'warn' };
    }
    const changed = lastAnswer() !== null && !same(lastAnswer(), k.request());
    return changed || asksForAnswer(k.sent(), openingBlocks(events())) ? null : { text: 'nothing to send – Tab to write', tone: 'info' };
  }

  // A Context as big as the window is not sent; the user makes room.
  function overBudget(total: number): boolean {
    const { over } = k.budgetOf(total);
    if (over) setStatus({ text: `over by ${formatTokens(over)} – sending blocked · d remove · e edit · c compact`, tone: 'error' });
    return over > 0;
  }

  // Whether the Context may go: nothing blocks it, it fits, and its references are read. The window is checked
  // first on the Gate's count, so a Context known to be too big reads no references; the count right
  // before sending checks again (halted).
  function ready(): boolean {
    return !blocked() && !(split() && overBudget(split()!.total)) && prepare();
  }
  // With an active policy the references are read first, then the policy edits the Context; the count right before
  // sending checks it.
  async function readyWith(policy: Policy): Promise<boolean> {
    return !blocked() && prepare() && (await deps.policy.runPolicy(policy));
  }
  function blocked(): boolean {
    const why = unsendable();
    if (why) setStatus(why);
    return why !== null;
  }
  // After the count right before sending: Esc cancelled it, or the Context does not fit.
  function halted(aborted: boolean, total: number): boolean {
    if (aborted) setStatus({ text: 'send cancelled', tone: 'info' });
    const halt = aborted || overBudget(total);
    if (halt) setStreaming(null);
    return halt;
  }

  // Not while a step runs, past a Headless Run's turns, or when pending calls go on instead.
  const held = () => !k.idle() || !deps.mayRequest() || loop.wentOn();

  // The check stays synchronous without a policy: a second send in the same tick finds the first streaming.
  async function send() {
    if (held()) return;
    const policy = deps.policies.active();
    // Before the policy: an Esc while it runs stops the loop after the answer.
    loop.setStopping(false);
    if (!(policy ? await readyWith(policy) : ready())) return void loop.setStopping(false);
    const { did, thinking } = deps.policy.takeRan();
    // The thinking the policy asked for goes with this request only (summary-reset: none while summarizing).
    const requested = k.prefixes().map(r => (thinking === undefined ? r : { ...r, thinking }));
    const payload = requested.at(-1)!;
    const abort = new AbortController();
    let ended = false;
    setStreaming({ thinking: '', text: '', abort, tokens: 0, first: null });
    setStatus(null);
    try {
      const { total } = await backend().count(requested);
      if (halted(abort.signal.aborted, total)) return deps.policy.withDid(did);
      append({ type: 'RequestSent', hash: Bun.hash(JSON.stringify(payload)).toString(16), tokens: total });
      sel.setMarked(new Set<number>());
      follow(nextId());
      // The answer as it streams, shown once a frame.
      const live: Streaming = { ...streaming()! };
      const frame = perFrame(() => {
        // The answer follows its reasoning: the selection moves on with it.
        if (live.thinking && live.text && !streaming()!.text && sel.selected() === nextId()) follow(nextId() + 1);
        setStreaming({ ...live });
      });
      const onThinking = (d: string) => {
        live.thinking += d;
        frame.schedule();
      };
      const onDelta = (d: string) => {
        live.text += d;
        frame.schedule();
      };
      const onToken = () => {
        live.tokens++;
        live.first ??= Date.now();
        frame.schedule();
      };
      const sent = Date.now();
      const chat = backend().chat(inlineImages(payload, deps.project.images.load), { signal: abort.signal, onDelta, onThinking, onToken, maxTokens: k.budgetOf(total).maxTokens });
      const result = await chat.finally(frame.flush);
      const speed = speedOf(result, live, sent);
      setStreaming(null);
      ended = loop.finish(result, did, speed);
    } catch (e) {
      setStreaming(null);
      setStatus({ text: `backend error: ${errorText(e)}`, tone: 'error' });
      deps.policy.withDid(did);
    }
    sel.keepSelection();
    if (ended) await sendOn();
  }

  // After an answer that ended the tool loop, the policy may ask to send on (summary-reset after the summary): it
  // edits the Context and it goes, without a message of the user. Esc while the answer streamed stops here.
  async function sendOn() {
    const policy = deps.policies.active();
    // A Subagent's summary is the last answer.
    if (!policy || loop.api.stopping() || deps.summing()) return;
    if (await deps.policy.sendsOn(policy)) await send();
  }

  return { api: { send } };
}

// What the server measured; else measured here: generation by the server's token count when it reports one,
// without prefill (before the first token); a first token within half a second is not worth telling.
function speedOf(result: ChatResult, { tokens, first }: Streaming, sent: number): string | null {
  const server = result.speed ?? {};
  if (first === null) return speedText(server);
  const wait = first - sent;
  return speedText({
    generation: server.generation ?? generationRate(result.usage?.completion_tokens ?? tokens, Date.now() - first) ?? undefined,
    prompt: server.prompt,
    firstToken: server.firstToken ?? (wait < 500 ? undefined : wait),
  });
}
