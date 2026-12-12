// The tool loop: an answer's calls are decided in order, run, answered by the user or held; then the results are sent.
import { batch, createMemo, createSignal } from 'solid-js';
import { quoted, sessionRules } from '../core/approval/approval';
import type { ChatResult } from '../core/tools/answer';
import type { RunResult } from '../core/tools/call';
import * as ops from '../core/context/operations';
import type { SessionEvent, Tool } from '../core/log/events';
import type { Block } from '../core/log/fold';
import { runningSubagents } from '../core/notes/background';
import { imageError, type ImageFiles } from '../core/notes/files';
import { IMAGE_EXTENSIONS, isImage } from '../core/notes/images';
import { answerBlocks } from '../core/tools/answer';
import type { Runner, Subagents, Terminal } from './ports';
import { answerText, parseQuestions, type Answer } from '../core/tools/question';
import { errorText, titleOf } from './text';
import type { GitSlice } from './git';
import type { Kernel } from './kernel';
import type { Rules } from './rules';
import type { SkillsSlice } from './skills';
import type { Asked, Status, View } from './types';

export const APPROVE = 'y run once · a allow for session · n reject · e edit';
export const QUESTION_HINT = 'the model asks – answer in the dock';
// The prediction checked against the server; a server reusing more than predicted is harmless.
const cacheMiss = ({ predicted, cached }: ChatResult) =>
  predicted !== null && cached !== null && cached < predicted ? `cache: predicted ${predicted} · server reused ${cached}` : null;
const notRunText = (why: string) => `⚠ tool call not run: ${why}`;

// The results held at the Gate: what happened, or that the loop paused.
const heldStatus = (notes: string[]): Status => ({ text: `${notes.join(' · ') || 'tool loop paused'} – review the results, Enter sends`, tone: notes.length ? 'warn' : 'ok' });

export type ToolLoop = ReturnType<typeof createToolLoop>;
// Who decides the calls the rules ask for instead of the user at the Gate (a Headless Run); with one, a Hold does not
// stop the loop: the results of calls not run go back to the model.
// stopped: the run was aborted, no further call is decided.
export type Driver = { ask: (call: Block) => void; stopped: () => boolean };
// How a call the rules ask for is decided: the terminal's choice, or no user to ask.
export type Choice = Awaited<ReturnType<Terminal['approve']>> | 'unattended';

export function createToolLoop(k: Kernel, sel: View, rules: Rules, git: GitSlice, tools: { runner: Runner; searcher: Runner; subagents: Subagents; skills: SkillsSlice; images: ImageFiles; send: () => void }) {
  const { context, nextId, append, apply, setStatus, running, setRunning } = k;
  const { follow } = sel;

  // Whether the answer's calls leave the results for review at the Gate: one was not run (rejected, denied, not a
  // bash call) or was killed with Esc. Otherwise, once every call ran, the results are sent: a timeout too, so the
  // model sees it and the conversation goes on.
  let held = false;
  let driver: Driver | null = null;

  // Esc while an answer streams or a call runs: the step finishes, then the tool loop stops at the Gate for changes;
  // Esc again aborts the step. Enter goes on.
  const [stopping, setStopping] = createSignal(false);
  // Esc: the first stops after the step, the second aborts it (then the loop stops anyway); while the policy runs
  // the step is the answer after it. The user's Compaction is aborted at once.
  function abort() {
    const step = k.streaming() ?? running() ?? k.policing();
    if (step && !stopping()) return void setStopping(true);
    setStopping(false);
    (k.policing() ?? step ?? k.compacting())?.abort?.abort();
  }
  // The loop goes on after a step, unless Esc asked to stop: then the next call waits, its results are held.
  function goOn(notes: string[]) {
    if (!stopping()) return advance(notes);
    setStopping(false);
    held = true;
    follow(ops.nextCall(context())?.id ?? nextId());
    setStatus({ text: [...notes, 'stopped – make your changes, Enter goes on'].join(' · '), tone: 'info' });
  }

  // The status line after an answer without calls to decide on: how it ended.
  function answerStatus(result: ChatResult, notRun: string | null): Status {
    const whileThinking = result.content || result.calls.length || !result.thinking ? '' : ' while thinking';
    if (result.finish === 'aborted') return { text: `⚠ aborted${whileThinking} – partial answer kept (cut off)`, tone: 'warn' };
    if (result.finish === 'length') return { text: `⚠ cut off at max_tokens${whileThinking}`, tone: 'warn' };
    if (notRun) return { text: notRunText(notRun), tone: 'warn' };
    return { text: 'answer complete', tone: 'ok' };
  }

  // The answer's text and Tool Calls become blocks; its calls are decided by the rules.
  // `policy`: what the active policy did before the request; `speed`: how fast the answer was generated.
  // Returns whether the answer ended the tool loop: complete, without calls.
  // A subagent call says where its Subagent runs, also when the config and not the call asks for the worktree:
  // decided once, as the user approves it.
  const inPlace = <E extends SessionEvent>(e: E): E =>
    e.type === 'BlockAdded' && e.kind === 'Tool Call' && e.tool === 'subagent' && tools.subagents.worktree(e.worktree) ? { ...e, worktree: true } : e;
  function finish(result: ChatResult, policy: string | null, speed: string | null = null): boolean {
    // Calls to a tool denied by rule are parsed too: they are answered "denied by rule".
    const { events: blocks, notRun } = answerBlocks(result, nextId(), [...k.toolsOn(), ...rules.denied()]);
    const events = blocks.map(inPlace);
    // At once: a rejected Question is never pending without its Tool Result.
    batch(() => {
      events.forEach(append);
      append({ type: 'ResponseReceived', usage: result.usage, cached: result.cached });
    });
    held = !!notRun;
    const miss = cacheMiss(result);
    // Calls to decide, or only a rejected Question already answered: the loop goes on.
    if (events.some(e => e.kind === 'Tool Call')) {
      goOn([policy, notRun && notRunText(notRun), miss && `⚠ ${miss}`].filter((n): n is string => !!n));
      return false;
    }
    const status = answerStatus(result, notRun);
    const text = [policy, status.text, miss && `⚠ ${miss}`].filter(Boolean).join(' · ');
    setStatus({ text, tone: miss ? 'warn' : status.tone, ...(speed && { speed }) });
    return status.tone === 'ok';
  }

  // A call refused anyway is not asked for.
  function actionOn(call: Block) {
    const action = rules.decided(call);
    return action === 'ask' && refusal(call) ? 'allow' : action;
  }
  // Decides the pending calls in order: an allowed one runs, a denied one is answered "denied by rule", the
  // first to ask for is selected. Then the results are sent, or held at the Gate. notes: what happened so far.
  function advance(notes: string[] = []) {
    if (driver?.stopped()) return;
    for (let call = ops.nextCall(context()); call; call = ops.nextCall(context())) {
      const action = actionOn(call);
      if (action === 'allow') return void run(call, notes);
      if (action !== 'deny') return awaitUser(call, notes);
      follow(nextId());
      held = true;
      apply(ops.deny(context(), call, nextId()));
      notes = [...notes, `⚠ denied by rule: ${titleOf(call)}`];
    }
    if (!held || driver) return void tools.send();
    setStatus(heldStatus(notes));
  }
  // Calls left pending by a stop go on as the rules decide them; one to ask for still blocks the send.
  function wentOn(): boolean {
    const pending = ops.nextCall(context());
    if (!pending || actionOn(pending) === 'ask') return false;
    held = false;
    advance();
    return true;
  }

  // The call waits for the user: a Question for its answer in the dock (it never needs Tool Approval), others for approval.
  function awaitUser(call: Block, notes: string[]) {
    follow(call.id);
    if (driver) return driver.ask(call);
    setStatus({ text: [...notes, call.tool === 'question' ? `? ${QUESTION_HINT}` : `? approve – ${APPROVE}`].join(' · '), tone: 'warn' });
  }

  const runnerOf = ({ tool }: Block) => (tool === 'websearch' ? tools.searcher : tool === 'subagent' ? tools.subagents : tools.runner);
  // Why a `subagent` call starts none now; null for every other call.
  const refusal = ({ tool, worktree }: Block) => (tool === 'subagent' ? tools.subagents.refused(runningSubagents(k.events()), worktree) : null);
  // Runs the call with its tool's runner; its output streams into a live Tool Result row, then the next call is decided.
  async function run(call: Block, notes: string[]) {
    const atOnce = AT_ONCE[call.tool as Tool];
    if (atOnce) return void (atOnce(call), goOn(notes));
    const refused = refusal(call);
    if (refused) return void (append(ops.toolResult(call, nextId(), { output: refused, exit: 1, stopped: null }, 0)), goOn(notes));
    const abort = new AbortController();
    const tool = runnerOf(call);
    setStopping(false);
    setRunning({ call, output: '', started: Date.now(), timeout: tool.timeout, abort });
    follow(nextId());
    setStatus(null);
    try {
      const onOutput = (text: string) => setRunning({ ...running()!, output: running()!.output + text });
      const result = await tool.run(call.content, { signal: abort.signal, onOutput, ...(call.background && { background: true }), ...(call.worktree && { worktree: true }) });
      ran(call, result, tool.timeout, notes);
    } catch (e) {
      setRunning(null);
      follow(call.id);
      setStatus({ text: `${call.tool ?? 'bash'} failed: ${errorText(e)}`, tone: 'error' });
    }
  }

  // A `skill` call: its Notes first, so they take ids before the Tool Result.
  function loadSkill(call: Block) {
    const result = tools.skills.run(call);
    append(ops.toolResult(call, nextId(), result, 0));
  }
  // An `image` call: its Tool Result, then the image as an @path reference adds it, placed after the answer's results.
  function attach(call: Block) {
    const file = call.content;
    const error = isImage(file) ? imageError(file, tools.images) : `not an image: ${file} (${IMAGE_EXTENSIONS.join(', ')})`;
    append(ops.toolResult(call, nextId(), { output: error ?? `attached ${file}`, exit: error ? 1 : 0, stopped: null }, 0));
    if (!error) append({ type: 'FileReferenced', id: nextId(), call: call.id, file });
  }
  // Tools resolved at once, without a runner; the loop goes on after them.
  const AT_ONCE: Partial<Record<Tool, (call: Block) => void>> = { skill: loadSkill, image: attach };
  // The run ended: its Tool Result (and the Background Process it left), then the next call is decided.
  function ran(call: Block, result: RunResult, timeout: number, notes: string[]) {
    setRunning(null);
    follow(nextId());
    append(ops.toolResult(call, nextId(), result, timeout));
    if (result.background) append({ type: 'BackgroundStarted', call: call.id, ...result.background });
    git.lookAgain();
    if (result.stopped === 'killed') held = true;
    goOn(result.stopped ? [...notes, `⚠ ${result.stopped}`] : notes);
  }

  // The Question the dock asks now: the next pending call, while nothing streams or runs.
  const asked = createMemo((): Asked | null => {
    const call = ops.nextCall(context());
    if (call?.tool !== 'question' || k.streaming() || running() || rules.verdictOf(call).action === 'deny') return null;
    const parsed = parseQuestions(JSON.parse(call.content));
    return 'questions' in parsed ? { call, questions: parsed.questions } : null;
  });
  // The user's answers, one per question: the Tool Result, written by the user; then the loop goes on.
  function answer(answers: Answer[]) {
    const question = asked();
    if (!question) return;
    follow(nextId());
    append({ type: 'BlockAdded', id: nextId(), kind: 'Tool Result', origin: 'user', content: answerText(question.questions, answers), call: question.call.id });
    advance();
  }
  // Esc: the Question is declined; the results are held at the Gate.
  function decline() {
    const question = asked();
    if (!question) return;
    notRun(ops.decline, question.call, ['question declined']);
  }

  // The selected Tool Call, if it may be decided on now.
  function decidable(): Block | null {
    const block = sel.selectedBlock();
    const error = block?.tool === 'question' && block.pending ? QUESTION_HINT : block ? ops.approvable(context(), block) : 'not awaiting approval';
    if (error) setStatus({ text: error, tone: 'info' });
    else sel.release();
    return error ? null : block!;
  }

  // y: run the call once. A call a rule denies never waits here: it is decided at once, an edited one too.
  function approve() {
    const call = decidable();
    if (call) void run(call, []);
  }
  // a: allow the call's command prefixes for the session – the preview shows them beforehand; they
  // are saved as Session Log events, then the call runs as allowed.
  function allowForSession() {
    const call = decidable();
    if (call) allowFor(call);
  }
  // Whether the call's prefixes could be allowed.
  function allowFor(call: Block): boolean {
    const found = sessionRules(rules.verdictOf(call));
    if ('error' in found) {
      setStatus({ text: found.error, tone: 'info' });
      return false;
    }
    for (const pattern of found.patterns) append({ type: 'AllowRuleAdded', pattern });
    advance([`allowed for session: ${quoted(found.patterns)}`]);
    return true;
  }
  // n: not run; the result says "rejected by user".
  function reject() {
    const call = decidable();
    if (!call) return;
    notRun(ops.reject, call);
  }
  // The call the rules ask for, decided by the driver; not by `decidable`, which acts on the selection. A call whose
  // prefixes cannot be allowed for the session runs once.
  function decide(call: Block, choice: Choice) {
    if (choice === 'session' && allowFor(call)) return;
    if (choice !== 'reject' && choice !== 'unattended') return void run(call, []);
    notRun(choice === 'reject' ? ops.reject : ops.unattended, call);
  }
  // The call is answered without running; the results are held at the Gate.
  function notRun(operation: typeof ops.reject, call: Block, notes: string[] = []) {
    held = true;
    follow(nextId());
    if (apply(operation(context(), call, nextId()))) advance(notes);
  }

  return {
    // What the view shows and does.
    api: {
      stopping, abort, asked, answer, decline, approve, allowForSession, reject,
      nextCall: () => ops.nextCall(context()),
    },
    setStopping, finish, advance, wentOn, decide,
    // No call is pending, no results are held for review or left unsent (after a cancelled or failed request, or when
    // the Session is opened again).
    rests: () => !held && !ops.nextCall(context()) && context().blocks.findLast(b => b.kind !== 'Note' && b.kind !== 'Image')?.kind !== 'Tool Result',
    drive: (d: Driver | null) => void (driver = d),
  };
}
