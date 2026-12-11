// A Tool Call as the model sends it: parsed into tool and content, sent back with its arguments; its result as text.
import type { Stopped, SubagentWorktree, Tool } from '../log/events';
import { TOOL_NAMES } from './catalog';
import { parseQuestions } from './question';

// The one argument of the other tools: a Tool Call's content. A question's content is all its arguments.
const ARGUMENT: Record<Exclude<Tool, 'question'>, string> = { bash: 'command', websearch: 'query', skill: 'name', image: 'path', subagent: 'prompt' };

// A run's output; exit: null when the run was stopped or still runs in the background.
// `leftover`: the command left processes running, which were killed when it ended.
// `background`: it still runs as a Background Process: its process group and log file.
export type RunResult = { output: string; exit: number | null; stopped: Stopped | null; leftover?: true; background?: Started };
// session: the id picked for a Subagent's Session; worktree: the one made for a Subagent.
export type Started = { pid: number; log: string; session?: string; worktree?: SubagentWorktree };
// Lines of a Background Process's output its Tool Result shows; the rest is in its log.
const BACKGROUND_LINES = 20;

// A tool call as the model sent it: arguments are a JSON string.
export type RawCall = { name: string; arguments: string };

// `tools`: the names in the Tools Block; a tool switched off is not run. A Question that cannot be asked is
// `rejected`: its Tool Result tells the model why (it never reaches the user).
// `background`: a bash call to run as a Background Process. `worktree`: a subagent call to run in a worktree of its own.
export type CallFlags = { background?: true; worktree?: true };
export type ParsedCall = ({ tool: Tool; content: string; rejected?: string } & CallFlags) | { error: string };
export function parseCall(call: RawCall, tools: string[]): ParsedCall {
  if (!TOOL_NAMES.includes(call.name)) return { error: `unknown tool ${call.name}` };
  const tool = call.name as Tool;
  if (!tools.includes(tool)) return { error: `tool ${tool} is off (/tools)` };
  let args: unknown;
  try {
    args = JSON.parse(call.arguments);
  } catch {
    return { error: 'arguments are not valid JSON' };
  }
  if (tool === 'question') {
    const parsed = parseQuestions(args);
    return { tool, content: call.arguments, ...('error' in parsed && { rejected: parsed.error }) };
  }
  const content = (args as Record<string, unknown> | null)?.[ARGUMENT[tool]];
  if (typeof content !== 'string') return { error: `no ${ARGUMENT[tool]} string` };
  return { tool, content, ...flags(tool, args as Record<string, unknown>) };
}

// Only bash runs in the background and only a subagent in a worktree of its own, and only with `true`.
const flags = (tool: Tool, args: Record<string, unknown>): CallFlags => ({
  ...(tool === 'bash' && args.background === true && { background: true }),
  ...(tool === 'subagent' && args.worktree === true && { worktree: true }),
});

// The arguments of a Tool Call as the model sent them.
export const callArguments = (tool: Tool, content: string, { background, worktree }: CallFlags = {}): string =>
  tool === 'question' ? content : JSON.stringify({ [ARGUMENT[tool]]: content, ...(background && { background }), ...(worktree && { worktree }) });

// Tool Result content: the output as is, then a line saying how the run ended. A Subagent's is the line only.
export function resultText({ output, exit, stopped, leftover, background }: RunResult, timeout: number, tool?: Tool): string {
  if (background) {
    const { pid, worktree } = background;
    // No log file: models poll a file they know of, though how the process ended comes to them by itself.
    const stop = `stop: kill -- -${pid}`;
    if (tool === 'subagent')
      return `[Subagent started: pid ${pid} · ${stop}${worktree ? ` · worktree ${worktree.path} · branch ${worktree.branch}` : ''} · when it ends, a message "Subagent pid ${pid} ended" with its result comes to you by itself; no need to poll]`;
    const last = output.trimEnd().split('\n').slice(-BACKGROUND_LINES).join('\n');
    return [last, `[running in the background: pid ${pid} · ${stop} · when it ends, a message "Background Process pid ${pid} ended" comes to you by itself; no need to poll]`].filter(Boolean).join('\n');
  }
  const end = stopped === 'killed' ? '[killed]' : stopped === 'timeout' ? `[timeout after ${timeout} s]` : `[exit ${exit}]`;
  const lines = [output.trimEnd(), leftover ? '[processes it left running were killed; start servers and other processes that keep running with background: true]' : '', end];
  return lines.filter(Boolean).join('\n');
}

// resultText read back: the output's lines and how the run ended, null when the result does not say (denied, rejected).
export function resultEnd(content: string): { output: string[]; end: string | null } {
  const lines = content.split('\n');
  const end = lines.at(-1)!.match(/^\[(.+)\]$/)?.[1] ?? null;
  return { output: end === null ? lines : lines.slice(0, -1), end };
}
