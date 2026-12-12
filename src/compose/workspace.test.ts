// Opening sessions without a view: what is logged, the policy they start with, where they run.
import { afterEach, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { startFakeLlamaCpp } from '../../test/fake-llamacpp';
import { startFakeOmlx } from '../../test/fake-omlx';
import { startTime } from '../adapters/bash/background';
import { configPaths } from '../adapters/fs/config';
import { ensureWorktree } from '../adapters/git/git';
import { projectSessionsDir } from '../adapters/store/session-log';
import { openSessionStore } from '../adapters/store/sessions';
import type { SessionEvent } from '../core/log/events';
import { newSession } from '../core/session/session';
import { openWorkspace, type OpenWith } from './workspace';

let fake: ReturnType<typeof startFakeLlamaCpp>;
const released: (() => void)[] = [];
afterEach(() => {
  released.splice(0).forEach(r => r());
  fake.stop();
});

function put(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const config = (url: string, extra = '') => `{
  "profiles": { "local": { "backend": "llamacpp", "endpoint": "${url}", "window": 2048 } },
  "defaultProfile": "local" ${extra}
}`;

// A workspace on a fresh project and config. sessions: logs already written; files: other files of the session store;
// git: a repository with one commit. sessions as a function: made once the project is there.
type Sessions = Record<string, SessionEvent[]>;
type Setup = { extra?: string; sessions?: Sessions | ((at: { project: string; worktrees: string }) => Sessions); files?: Record<string, string>; git?: boolean };
async function workspace({ extra = '', sessions = {}, files = {}, git = false }: Setup = {}) {
  fake = startFakeLlamaCpp({ nCtx: 4096, model: 'qwen3-8b.gguf' });
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'resector-compose-')));
  const project = join(root, 'project');
  mkdirSync(project);
  if (git) {
    put(join(project, 'a.txt'), 'a\n');
    for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init']]) Bun.spawnSync(['git', ...args], { cwd: project });
  }
  const paths = configPaths({ home: join(root, 'home'), cwd: project, env: {} });
  put(paths.global, config(fake.url, extra));
  const sessionsDir = projectSessionsDir(paths);
  const logged = typeof sessions === 'function' ? sessions({ project, worktrees: join(paths.projectHome.data, 'worktrees') }) : sessions;
  for (const [id, events] of Object.entries(logged)) put(join(sessionsDir, `${id}.jsonl`), events.map(e => JSON.stringify(e) + '\n').join(''));
  for (const [name, text] of Object.entries(files)) put(join(sessionsDir, name), text);
  const store = openSessionStore(sessionsDir, { id: () => 'ses_new' });
  const ws = await openWorkspace({ paths, store, cwd: project, openFile: async () => {}, onReopen: () => {} });
  const open = async (how?: OpenWith) => {
    const opened = await ws.open(ws.config()!, how);
    released.push(opened.release);
    return opened;
  };
  const log = (id: string) => readFileSync(join(sessionsDir, `${id}.jsonl`), 'utf8').trim().split('\n').map(l => JSON.parse(l) as SessionEvent);
  return { ws, open, log, project, paths, sessionsDir };
}

test('a new session is logged and starts with the default policy on', async () => {
  const { ws, open, log, sessionsDir } = await workspace();
  const { id, options } = await open();
  expect(id).toBe('ses_new');
  expect(log(id)[0]).toMatchObject({ type: 'SessionCreated', profile: 'local' });
  expect(log(id).find(e => e.type === 'BlockAdded' && e.origin === 'environment')).toMatchObject({
    content: expect.stringContaining(`\nsession logs: ${sessionsDir} (this session: ses_new.jsonl)`),
  });
  expect(ws.policies.active()?.name).toBe('summary-reset');
  expect(options.notice).toEqual({ text: 'new session', tone: 'ok' });
});

test('a new session with an unknown defaultPolicy starts without one and says why', async () => {
  const { ws, open } = await workspace({ extra: ', "defaultPolicy": "nope"' });
  const { options } = await open();
  expect(ws.policies.active()).toBeNull();
  expect(options.notice).toEqual({ text: 'new session · defaultPolicy nope – no such policy', tone: 'warn' });
});

test('a new session starts with what it is opened with: profile, policy, thinking, tools, worktree, Auto-approve', async () => {
  const { ws, open, log, paths } = await workspace({ git: true });
  const { id, options } = await open({ start: { profile: 'local', policy: 'off', thinking: 'high', tools: ['bash'], worktree: true, autoApprove: true } });
  const events = log(id);
  expect(events[0]).toMatchObject({ type: 'SessionCreated', profile: 'local' });
  expect(events.find(e => e.type === 'BlockAdded' && e.kind === 'Tools')).toMatchObject({ content: expect.not.stringContaining('question') });
  expect(events.filter(e => e.type === 'ThinkingSet' || e.type === 'WorktreeSet')).toEqual([{ type: 'ThinkingSet', thinking: 'high' }, { type: 'WorktreeSet', on: true }]);
  expect([ws.policies.active(), options.autoApprove!.on()]).toEqual([null, true]);
  expect(options.approval.root).toBe(join(paths.projectHome.data, 'worktrees', id));
});

test('Auto-approve starts as configured, on by default; switched since, it stays when another session is opened', async () => {
  const { open } = await workspace();
  const { options } = await open();
  expect(options.autoApprove!.on()).toBe(true);
  options.autoApprove!.set(false);
  expect((await open()).options.autoApprove!.on()).toBe(false);
  const off = await workspace({ extra: ', "autoApprove": false' });
  expect((await off.open()).options.autoApprove!.on()).toBe(false);
});

const chat = (profile: string, checkout?: string): SessionEvent[] => [
  ...newSession(profile, 'You are terse.', checkout ? { checkout } : undefined),
  { type: 'BlockAdded', id: 3, kind: 'User', origin: 'user', content: 'hi there' },
];

test('a resumed session whose profile is gone falls back to the default one', async () => {
  const { open, log } = await workspace({ sessions: { ses_old: chat('gone') } });
  const { id, options } = await open({ which: 'ses_old' });
  expect(id).toBe('ses_old');
  expect(log(id).at(-1)).toEqual({ type: 'ProfileFallback', profile: 'local' });
  expect(options.notice).toEqual({ text: 'resumed "hi there" · profile "gone" not in config → local', tone: 'warn' });
});

// Profiles in this order: the default one on a model the server does not run, one on a silent port, one on the model
// it runs.
async function withRunningModel(sessions?: Sessions) {
  const omlx = startFakeOmlx({ models: [{ id: 'small', maxModelLen: 4096 }] });
  released.push(omlx.stop);
  const setup = await workspace({ sessions });
  put(setup.paths.global, `{
    "profiles": {
      "big": { "backend": "omlx", "endpoint": "${omlx.url}", "model": "big" },
      "silent": { "backend": "omlx", "endpoint": "http://localhost:1", "model": "small" },
      "small": { "backend": "omlx", "endpoint": "${omlx.url}", "model": "small" }
    },
    "defaultProfile": "big"
  }`);
  return setup;
}

test('a new session whose default profile\'s model does not run starts on the first profile whose model runs', async () => {
  const { open, log } = await withRunningModel();
  const { id, options } = await open();
  expect(log(id)[0]).toMatchObject({ type: 'SessionCreated', profile: 'small' });
  expect(log(id).some(e => e.type === 'ProfileFallback')).toBe(false);
  expect(options.notice).toEqual({ text: 'new session', tone: 'ok' });
});

test('a profile asked for by name does not give way: its backend\'s error stands', async () => {
  const { open, sessionsDir } = await withRunningModel();
  await expect(open({ start: { profile: 'big', autoApprove: true } })).rejects.toThrow('oMLX does not serve model "big"');
  expect(existsSync(join(sessionsDir, 'ses_new.jsonl'))).toBe(false);
});

test('a resumed session whose model does not run falls back to a profile whose model runs', async () => {
  const { open, log } = await withRunningModel({ ses_old: chat('big') });
  const { options } = await open({ which: 'ses_old' });
  expect(log('ses_old').at(-1)).toEqual({ type: 'ProfileFallback', profile: 'small' });
  expect(options.notice).toEqual({ text: 'resumed "hi there"', tone: 'ok' });
});

test('with no profile whose model runs, the default profile\'s error stands', async () => {
  const { open, paths } = await withRunningModel();
  put(paths.global, readFileSync(paths.global, 'utf8').replace('"model": "small" }\n    }', '"model": "gone" }\n    }'));
  await expect(open()).rejects.toThrow('oMLX does not serve model "big"');
});

test('a session in its worktree runs there', async () => {
  const { open, paths } = await workspace({ git: true, sessions: { ses_old: [...chat('local'), { type: 'WorktreeSet', on: true }] } });
  const { options } = await open({ which: 'ses_old' });
  expect(options.approval.root).toBe(join(paths.projectHome.data, 'worktrees', 'ses_old'));
});

test('a session whose checkout is gone runs in the current one and says so', async () => {
  const { open, project } = await workspace({ sessions: { ses_old: chat('local', '/nowhere/gone') } });
  const { options } = await open({ which: 'ses_old' });
  expect(options.approval.root).toBe(project);
  expect(options.notice?.text).toContain('checkout /nowhere/gone gone – runs in');
});

test('releasing a session logs its Background Processes as ended with it, also with no Gate listening', async () => {
  const { open, log } = await workspace({ extra: ', "bash": { "backgroundWait": 0.2 }' });
  const { id, options, release } = await open();
  const result = await options.runner.run('sleep 30', { signal: new AbortController().signal, onOutput: () => {}, background: true });
  options.log.append({ type: 'BackgroundStarted', call: 9, ...result.background! });
  await release();
  expect(log(id).at(-1)).toEqual({ type: 'BackgroundExited', call: 9, signal: 'session ended' });
});

// A process group as a crashed resector left it, with its record.
function orphan() {
  const child = spawn('bash', ['-c', 'sleep 30 & wait'], { detached: true, stdio: 'ignore' });
  child.unref();
  const pid = child.pid!;
  return { pid, record: JSON.stringify([{ pid, started: startTime(pid) }]), kill: () => process.kill(-pid, 'SIGKILL') };
}
const groupAlive = (pid: number) => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
};
const started = (pid: number): SessionEvent[] => [...chat('local'), { type: 'BackgroundStarted', call: 9, pid, log: '/logs/x.log' }];

test('at start, a Background Process left by a crashed resector is killed and logged as orphaned', async () => {
  const left = orphan();
  const { log, sessionsDir } = await workspace({ sessions: { ses_old: started(left.pid) }, files: { 'ses_old.background': left.record } });
  while (groupAlive(left.pid)) await Bun.sleep(20);
  expect(log('ses_old').at(-1)).toEqual({ type: 'BackgroundExited', call: 9, signal: 'orphaned' });
  expect(existsSync(join(sessionsDir, 'ses_old.background'))).toBe(false);
});

test('at start, a recorded Background Process already gone is logged as orphaned too', async () => {
  const dead = Bun.spawnSync(['true']).pid;
  const { log } = await workspace({ sessions: { ses_old: started(dead) }, files: { 'ses_old.background': JSON.stringify([{ pid: dead, started: 'then' }]) } });
  expect(log('ses_old').at(-1)).toEqual({ type: 'BackgroundExited', call: 9, signal: 'orphaned' });
});

test('the report of a Subagent left by a crashed resector is logged with its end', async () => {
  const dead = Bun.spawnSync(['true']).pid;
  const report = { session: 'ses_sub', turns: 2, tokens: 500 };
  const files = { 'ses_old.background': JSON.stringify([{ pid: dead, started: 'then' }]), [`../background/ses_old/${dead}.report.json`]: JSON.stringify(report) };
  const { log } = await workspace({ sessions: { ses_old: started(dead) }, files });
  expect(log('ses_old').at(-1)).toEqual({ type: 'BackgroundExited', call: 9, signal: 'orphaned', report });
});

test('at start, the Background Processes of a session open in another instance are left running', async () => {
  const left = orphan();
  try {
    const files = { 'ses_old.background': left.record, 'ses_old.lock': String(process.ppid) };
    const { log, sessionsDir } = await workspace({ sessions: { ses_old: started(left.pid) }, files });
    await Bun.sleep(100);
    expect(groupAlive(left.pid)).toBe(true);
    expect(log('ses_old').at(-1)).toMatchObject({ type: 'BackgroundStarted' });
    expect(existsSync(join(sessionsDir, 'ses_old.background'))).toBe(true);
  } finally {
    left.kill();
  }
});

test('deleting a session kills the Background Processes it still has, and removes its record and logs', async () => {
  const { ws, paths, sessionsDir } = await workspace({ sessions: { ses_old: chat('local') } });
  const left = orphan();
  const logs = join(paths.projectHome.data, 'background', 'ses_old');
  put(join(logs, `${left.pid}.log`), 'up\n');
  put(join(sessionsDir, 'ses_old.background'), left.record);
  ws.deleteSession('ses_old');
  while (groupAlive(left.pid)) await Bun.sleep(20);
  expect([existsSync(join(sessionsDir, 'ses_old.jsonl')), existsSync(join(sessionsDir, 'ses_old.background')), existsSync(logs)]).toEqual([false, false, false]);
});

test('a session open in another instance is not deleted, its Background Processes keep running', async () => {
  const left = orphan();
  try {
    const files = { 'ses_old.background': left.record, 'ses_old.lock': String(process.ppid) };
    const { ws } = await workspace({ sessions: { ses_old: started(left.pid) }, files });
    expect(() => ws.deleteSession('ses_old')).toThrow('open in another resector instance');
    await Bun.sleep(100);
    expect(groupAlive(left.pid)).toBe(true);
  } finally {
    left.kill();
  }
});

test('a running Background Process is in its session\'s record until the session is released', async () => {
  const { open, sessionsDir } = await workspace({ extra: ', "bash": { "backgroundWait": 0.2 }' });
  const { id, options, release } = await open();
  const result = await options.runner.run('sleep 30', { signal: new AbortController().signal, onOutput: () => {}, background: true });
  expect(JSON.parse(readFileSync(join(sessionsDir, `${id}.background`), 'utf8'))).toMatchObject([{ pid: result.background!.pid }]);
  await release();
  expect(existsSync(join(sessionsDir, `${id}.background`))).toBe(false);
});

const gitIn = (dir: string, ...args: string[]) => Bun.spawnSync(['git', ...args], { cwd: dir }).stdout.toString().trim();
// A Subagent's worktree as its parent Session made it.
function subagentWorktree(project: string, worktrees: string, session: string) {
  ensureWorktree(project, worktrees, session);
  return { path: join(worktrees, session), branch: `resector/${session}`, base: gitIn(project, 'rev-parse', 'HEAD') };
}

test('a Subagent\'s Session takes the id its parent picked and runs in the worktree made for it', async () => {
  const { open, paths, project } = await workspace({ git: true });
  const worktree = subagentWorktree(project, join(paths.projectHome.data, 'worktrees'), 'ses_child');
  const { id, options } = await open({ id: 'ses_child', start: { worktree: true, autoApprove: true } });
  expect(id).toBe('ses_child');
  expect(options.approval.root).toBe(worktree.path);
});

test('an id picked for a Session that exists already is refused', async () => {
  const { open } = await workspace({ sessions: { ses_old: chat('local') } });
  expect(open({ id: 'ses_old', start: { autoApprove: true } })).rejects.toThrow('session ses_old exists');
});

// A Background Process that ends by itself, logged as a Subagent's start in `worktree`; resolves with its end as the
// Gate hears it.
async function endedIn(opened: Awaited<ReturnType<Awaited<ReturnType<typeof workspace>>['open']>>, worktree: ReturnType<typeof subagentWorktree>) {
  const { options } = opened;
  const end = new Promise(resolve => options.background!.onExit((_, end) => resolve(end)));
  const result = await options.runner.run('sleep 0.4', { signal: new AbortController().signal, onOutput: () => {}, background: true });
  options.log.append({ type: 'BackgroundStarted', call: 9, ...result.background!, worktree });
  return end;
}

test('at a Subagent\'s end its worktree left empty is removed with its branch; one with changes stays, and its end says so', async () => {
  const { open, paths, project } = await workspace({ git: true, extra: ', "bash": { "backgroundWait": 0.1 }' });
  const worktrees = join(paths.projectHome.data, 'worktrees');
  const opened = await open();
  const empty = subagentWorktree(project, worktrees, 'ses_a');
  expect(await endedIn(opened, empty)).toEqual({ exit: 0 });
  expect(existsSync(empty.path)).toBe(false);
  expect(gitIn(project, 'branch', '--format=%(refname:short)')).toBe('main');
  const changed = subagentWorktree(project, worktrees, 'ses_b');
  put(join(changed.path, 'new.txt'), 'new\n');
  expect(await endedIn(opened, changed)).toEqual({ exit: 0, worktree: { dirty: true } });
  expect(existsSync(changed.path)).toBe(true);
});

test('the worktree of a Subagent left by a crashed resector is settled at start: removed when empty', async () => {
  const dead = Bun.spawnSync(['true']).pid;
  let worktree: ReturnType<typeof subagentWorktree>;
  const { log } = await workspace({
    git: true, files: { 'ses_old.background': JSON.stringify([{ pid: dead, started: 'then' }]) },
    sessions: ({ project, worktrees }) => {
      worktree = subagentWorktree(project, worktrees, 'ses_sub');
      return { ses_old: [...chat('local'), { type: 'BackgroundStarted', call: 9, pid: dead, log: '/logs/x.log', worktree }] };
    },
  });
  expect(log('ses_old').at(-1)).toEqual({ type: 'BackgroundExited', call: 9, signal: 'orphaned' });
  expect(existsSync(worktree!.path)).toBe(false);
});

const parentOf = (...sessions: string[]): SessionEvent[] => [
  ...chat('local'),
  ...sessions.flatMap((session, i): SessionEvent[] => [
    { type: 'BlockAdded', id: 9 + i, kind: 'Tool Call', origin: 'model', tool: 'subagent', content: 'look' },
    { type: 'BackgroundStarted', call: 9 + i, pid: 1, log: '/logs/x.log', session },
  ]),
];

// A parent Session with three Subagents: one with a clean worktree, one with a commit in its worktree, one never opened.
async function withSubagents() {
  const at = await workspace({ git: true, sessions: { ses_p: parentOf('ses_a', 'ses_b', 'ses_none'), ses_a: chat('local'), ses_b: chat('local'), ses_other: chat('local') } });
  const worktrees = join(at.paths.projectHome.data, 'worktrees');
  const clean = subagentWorktree(at.project, worktrees, 'ses_a').path;
  const committed = subagentWorktree(at.project, worktrees, 'ses_b').path;
  gitIn(committed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'work');
  const left = () => ['ses_p', 'ses_a', 'ses_b', 'ses_other'].filter(id => existsSync(join(at.sessionsDir, `${id}.jsonl`)));
  return { ...at, clean, committed, left };
}

test('deleting a session deletes its Subagents\' with their worktrees and reports the branches kept', async () => {
  const { ws, project, paths, clean, committed, left } = await withSubagents();
  const logs = join(paths.projectHome.data, 'background', 'ses_a');
  put(join(logs, '1.log'), 'up\n');
  expect(ws.deleteSession('ses_p')).toEqual(['branch resector/ses_b kept – not merged']);
  expect(left()).toEqual(['ses_other']);
  expect([clean, committed, logs].map(p => existsSync(p))).toEqual([false, false, false]);
  expect(gitIn(project, 'branch', '--format=%(refname:short)').split('\n')).toEqual(['main', 'resector/ses_b']);
});

test('a Subagent\'s session is deleted on its own', async () => {
  const { ws, clean, committed, left } = await withSubagents();
  expect(ws.deleteSession('ses_a')).toEqual([]);
  expect(left()).toEqual(['ses_p', 'ses_b', 'ses_other']);
  expect([existsSync(clean), existsSync(committed)]).toEqual([false, true]);
});

test('uncommitted changes in a Subagent\'s worktree: deleting the parent removes nothing unless forced', async () => {
  const { ws, clean, committed, left } = await withSubagents();
  put(join(committed, 'new.txt'), 'new\n');
  expect([ws.worktreeDirty('ses_p'), ws.worktreeDirty('ses_a')]).toEqual([true, false]);
  expect(() => ws.deleteSession('ses_p')).toThrow('--force');
  expect(left()).toEqual(['ses_p', 'ses_a', 'ses_b', 'ses_other']);
  expect(existsSync(clean)).toBe(true);
  ws.deleteSession('ses_p', true);
  expect(left()).toEqual(['ses_other']);
});

test('with a Subagent\'s session open in another instance the parent is not deleted, nothing is removed', async () => {
  const { ws, sessionsDir, clean, left } = await withSubagents();
  put(join(sessionsDir, 'ses_b.lock'), String(process.ppid));
  expect(() => ws.deleteSession('ses_p')).toThrow('session ses_b is open in another resector instance');
  expect(left()).toHaveLength(4);
  expect(existsSync(clean)).toBe(true);
});
