// The tool catalog: bash, websearch, question, skill, image and subagent, their definitions, and the Tools Block content offering them.
import { QUESTION_DEFINITION } from './question';

type ToolDefinition = { name: string; description: string; parameters: object };
// Every tool the harness runs; the Tools Block holds those switched on (/tools).
const CATALOG: ToolDefinition[] = [
  {
    name: 'bash',
    description:
      'Run a shell command in the project root. Returns combined stdout/stderr and the exit code. ' +
      'With background: true it keeps running: returns its first output, pid and log file after a few seconds. Use it only for processes that do not end by themselves (servers, watchers); ' +
      'run commands whose result you need (builds, tests, installs) without it, even when they take long.',
    parameters: {
      type: 'object',
      properties: { command: { type: 'string' }, background: { type: 'boolean', description: 'only for processes that do not end by themselves (servers, watchers); ends with the session' } },
      required: ['command'],
    },
  },
  {
    name: 'websearch',
    description: 'Search the web (DuckDuckGo). Returns title, URL and abstract of the top results as JSON.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  QUESTION_DEFINITION,
  {
    name: 'skill',
    description:
      'Load a skill into the context by its name. The available skills and what they do are listed in the Skills note; ' +
      "call this with a skill's name to read its full instructions before doing the task it covers. " +
      'Its dependencies load with it.',
    parameters: { type: 'object', properties: { name: { type: 'string', description: 'the name of the skill to load' } }, required: ['name'] },
  },
  {
    name: 'image',
    description:
      'Look at an image file (png, jpg, jpeg, gif, webp), e.g. a screenshot you took. The image is attached after the ' +
      'results of your tool calls.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'the image file, relative to the project root' } }, required: ['path'] },
  },
  {
    name: 'subagent',
    description:
      'Start a subagent: a run of its own that works on the prompt in the background with the same project. It does not know ' +
      'this conversation, so the prompt must hold everything it needs. Returns at once with its pid and log file; it keeps ' +
      'running, and a Note with its summary tells you once it ended: do not poll, a session at rest gets it by itself. A headless run (-p) has to wait for it itself (e.g. sleep through bash): ' +
      'when you answer without calls, the run ends and stops its subagents. Set `worktree` as soon as the subagent changes files: ' +
      'it then works in a git worktree of its own, on a branch started from your HEAD; your uncommitted changes are not in it. ' +
      'The result and the Note name the worktree and its branch; bringing its commits in is your work (e.g. git merge <branch>). ' +
      'A worktree it leaves without commits or changes is removed.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'the whole task, with all it needs to know' },
        worktree: { type: 'boolean', description: 'run it in a git worktree of its own, on a branch of its own' },
      },
      required: ['prompt'],
    },
  },
];
export const TOOL_NAMES = CATALOG.map(t => t.name);
// The tools of a Subagent asked to have `names`, without any asked for every one: it starts none itself.
export const subagentTools = (names = TOOL_NAMES) => names.filter(n => n !== 'subagent');

// Tools Block content, protocol-neutral: name, description, JSON schema of the arguments.
const toolsContent = (tools: ToolDefinition[]) => JSON.stringify(tools, null, 2);
// A new session's Tools Block: every tool; /tools switches one off (websearch needs ddgr, image a vision model).
export const TOOLS = toolsContent(CATALOG);

// The names of the tools in Tools Block content.
export const toolsIn = (tools: string): string[] => (JSON.parse(tools) as { name: string }[]).map(t => t.name);

// Title of the Tools Block: the tool names.
export const toolNames = (tools: string): string => toolsIn(tools).join(', ') || 'no tools';

// /tools <name>: the Tools Block content with the tool switched on or off, in catalog order.
export function toggleTool(tools: string, name: string): { content: string } | { error: string } {
  if (!TOOL_NAMES.includes(name)) return { error: `unknown tool ${name} – ${TOOL_NAMES.join(' ')}` };
  const on = toolsIn(tools);
  return { content: toolsWith(on.includes(name) ? on.filter(n => n !== name) : [...on, name]) };
}
// Tools Block content with the named tools, in catalog order.
export const toolsWith = (names: string[]) => toolsContent(CATALOG.filter(t => names.includes(t.name)));
