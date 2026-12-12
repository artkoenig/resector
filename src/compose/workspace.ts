// The app's wiring outside any view: config and Context Policies, opening a new or resumed session, where it runs
// (checkout or Session Worktree) and the ports for it. Shared by the TUI and runs without it.
import { existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createSignal } from 'solid-js';
import { connect, isSupported } from '../adapters/backend/connect';
import { servedModels } from '../adapters/backend/discover';
import { createBackground, reapOrphans, type Background } from '../adapters/bash/background';
import { readReport } from '../adapters/bash/report';
import { createRunner } from '../adapters/bash/runner';
import { createSplit } from '../adapters/bash/split';
import { createSubagents } from '../adapters/bash/subagent';
import { loadConfig, type ConfigPaths } from '../adapters/fs/config';
import { loadPolicies } from '../adapters/fs/policies';
import { listProjectFiles, probeEnvironment, projectFiles, projectImages, projectInstructions, projectTexts, tilde } from '../adapters/fs/project';
import { discoverSkills } from '../adapters/fs/skills';
import { ensureWorktree, isRepository, listBranches, locateCheckout, mainCheckout, removeWorktree, settleWorktree, status, switchBranch, topLevel, watchHead, worktreeDirty } from '../adapters/git/git';
import { createSearcher } from '../adapters/search/ddgr';
import type { OpenSession, SessionStore } from '../adapters/store/sessions';
import type { Split } from '../core/approval/approval';
import type { BackgroundEnd, SessionEvent } from '../core/log/events';
import { fold } from '../core/log/fold';
import { exitOf, runningAs } from '../core/notes/background';
import { environmentText } from '../core/notes/environment';
import { BUILT_IN, DEFAULT_POLICY } from '../core/policy/built-in';
import type { Policy } from '../core/policy/policy';
import type { Settings } from '../core/config/headless';
import { familyOf, subagentsOf } from '../core/session/family';
import { checkoutOf, inWorktree, newSession, skillsUpdate, summarize, type SessionRef } from '../core/session/session';
import type { Skill } from '../core/skills/skills';
import type { AutoApprove, Background as Processes, GateOptions, Git, Policies, SessionLog, Status } from '../gate';
import { errorText } from '../gate/text';

export type WorkspaceOptions = {
  paths: ConfigPaths;
  store: SessionStore;
  // The checkout started in: where new sessions run unless in their worktree; default the working directory.
  cwd?: string;
  // Opens a project file (`e` on an @path reference).
  openFile: (file: string) => Promise<void>;
  // The session runs elsewhere now (worktree switched): the options that changed, its events as logged.
  onReopen: (changed: Pick<GateOptions, Running | 'events' | 'notice'>) => void;
};

export type Loaded = NonNullable<ReturnType<typeof loadConfig>>;
type Running = 'runner' | 'searcher' | 'subagents' | 'approval' | 'project' | 'git';
// What a view adds to the Gate's options.
type ViewOptions = 'editor' | 'clipboard' | 'openSessions';
// What a new session starts with instead of the config's defaults (a Headless Run's settings).
export type StartWith = Omit<Settings, 'show' | 'maxTurns'>;
// release: stops the session's Background Processes, then frees it for other instances.
export type Opened = { id: string; options: Omit<GateOptions, ViewOptions>; release: () => Promise<void> };
export type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Session = { opened: OpenSession; events: SessionEvent[] };

const DEFAULT_TIMEOUT = 120;
// Seconds a Background Process is waited for before its result.
const DEFAULT_BACKGROUND_WAIT = 5;
// A websearch runs into this timeout (seconds).
const SEARCH_TIMEOUT = 30;

// which: a session to resume, else a new session (with start, and the id picked for it); started: at start.
export type OpenWith = { which?: SessionRef; started?: boolean; start?: StartWith; id?: string };

// Loads the Context Policies once; the active policy and Auto-approve belong to the app, they stay when switching
// sessions. Auto-approve starts as configured.
export async function openWorkspace(options: WorkspaceOptions) {
  const { paths, store } = options;
  const [active, setActive] = createSignal<Policy | null>(null);
  const loadedPolicies = await loadPolicies(paths.policies, BUILT_IN);
  const policies: Policies = { all: loadedPolicies.policies, active, set: setActive };
  const [autoOn, setAutoOn] = createSignal(false);
  // Set from the config with the first session opened; after that /auto decides.
  let autoConfigured = false;
  const autoApprove: AutoApprove = { on: autoOn, set: setAutoOn };
  // Policies that failed to load, reported once in the first status line.
  let failed = loadedPolicies.failed;
  // tree-sitter-bash, loaded once.
  let split: Split | undefined;
  // The checkout started in (or its subdirectory), as a real path, so that sessions logged with it are found.
  const cwd = options.cwd ?? process.cwd();
  const here = locateCheckout(cwd, null) ?? cwd;
  const repository = isRepository(here);
  const project = mainCheckout(here);
  // Session Worktrees live in the Project Home's data root (ADR 0004).
  const worktrees = join(paths.projectHome.data, 'worktrees');
  // The logs of a session's Background Processes.
  const backgroundLogs = (id: string) => join(paths.projectHome.data, 'background', id);
  // Background Processes that outlived a resector (crash, SIGKILL), of sessions no live instance holds: killed, and
  // logged as ended for every one recorded, so none stays running in its Session Log.
  for (const id of store.orphaned()) {
    for (const pid of reapOrphans(store.backgroundRecord(id))) {
      const exited = store.has(id) && exitOf(store.read(id), pid, settled(store.read(id), pid, { signal: 'orphaned', ...readReport(backgroundLogs(id), pid) }));
      if (exited) store.append(id, exited);
    }
  }
  // The end of process group `pid` with what is left of the worktree made for it, a Subagent's: removed when left
  // empty; one that cannot be looked at is named as left.
  function settled(events: SessionEvent[], pid: number, end: BackgroundEnd): BackgroundEnd {
    const worktree = runningAs(events, pid)?.worktree;
    if (!worktree) return end;
    let left: BackgroundEnd['worktree'];
    try {
      left = settleWorktree(here, worktree) ?? undefined;
    } catch {
      left = { dirty: false };
    }
    return { ...end, ...(left && { worktree: left }) };
  }
  // An id for a Subagent's Session, picked by its parent: no Session and no worktree has it, and none was picked that
  // its Subagent has yet to open.
  const picked = new Set<string>();
  function subagentSession(): string {
    const id = store.vacant(id => picked.has(id) || existsSync(join(worktrees, id)));
    picked.add(id);
    return id;
  }
  // A Session with its Subagents', which are deleted with it.
  const family = (id: string) => familyOf(id, id => (store.has(id) ? subagentsOf(store.read(id)) : []));
  const dirty = (id: string) => repository && worktreeDirty(worktrees, id);
  // The status text for an unmerged branch kept; none outside a repository.
  function dropWorktree(id: string, force: boolean): string[] {
    const removed = repository ? removeWorktree(here, worktrees, id, force) : null;
    return removed?.kept ? [`branch ${removed.branch} kept – not merged`] : [];
  }
  // The project as seen from where session `id` runs: its checkout or its worktree.
  const projectAt = (dir: string, id: string, checkout = here) => ({
    read: projectFiles(dir),
    isText: projectTexts(dir),
    // Copies of images sent, shared by the Project's sessions.
    images: projectImages(dir, join(paths.projectHome.data, 'images')),
    list: () => listProjectFiles(dir),
    environment: () => environmentText({ ...probeEnvironment(dir), worktree: dir !== checkout, session: { logs: store.dir, id } }),
    open: (path: string) => options.openFile(resolve(dir, path)),
  });

  // Compaction runs on the profile's compactionProfile, else on the session's own backend (null). Its own slot
  // where the server has several, so the session cache stays.
  const compactor = (config: Loaded, name: string, session: string) => async () => {
    const other = config.profile(name).compactionProfile;
    return other && other !== name ? { profile: other, backend: await connect(config.profile(other), `${session}:compaction`) } : null;
  };

  function create(loaded: Loaded, start: StartWith | undefined, skills: Skill[], id?: string, name = start?.profile) {
    const opened = store.create(id);
    const profile = loaded.profile(name);
    // The project instructions are read once, now.
    const events = newSession(profile.name, loaded.systemPrompt(profile), {
      environment: projectAt(here, opened.id).environment(),
      // From the checkout's top level, also when started in a subdirectory.
      instructions: projectInstructions(topLevel(here), paths.projectHome.config),
      checkout: here,
      tools: start?.tools,
      skills,
    });
    if (start?.thinking !== undefined) events.push({ type: 'ThinkingSet', thinking: start.thinking });
    if (start?.worktree) events.push({ type: 'WorktreeSet', on: true });
    events.forEach(opened.log.append);
    // A new session starts with the configured policy on; when switched to, a resumed one keeps the app's.
    const missing = switchOnDefault(loaded, start?.policy);
    const notice = missing ? { text: `new session · ${missing}`, tone: 'warn' as const } : { text: 'new session', tone: 'ok' as const };
    return { opened, events, notice };
  }

  // The configured policy switched on (summary-reset unless set, none with `off`); why not, if no such policy.
  function switchOnDefault(loaded: Loaded, name = loaded.config.defaultPolicy ?? DEFAULT_POLICY): string | null {
    const policy = name === 'off' ? null : policies.all.find(p => p.name === name);
    if (policy) setActive(policy);
    return policy === undefined ? `defaultPolicy ${name} – no such policy` : null;
  }

  // Resume = replay; a Model Profile missing from the config falls back to the default one.
  // started: resumed at start (-c), so the app has no policy yet; it starts with the configured one, as a new session.
  function resume(loaded: Loaded, which: SessionRef, started: boolean, skills: Skill[]) {
    const opened = store.open(which);
    const events: SessionEvent[] = [...opened.events];
    const texts = [`resumed "${summarize(events).title}"`];
    const missing = started && switchOnDefault(loaded);
    if (missing) texts.push(missing);
    const { profile } = fold(events);
    if (!(profile in loaded.config.profiles)) {
      const fallback: SessionEvent = { type: 'ProfileFallback', profile: loaded.profile().name };
      opened.log.append(fallback);
      events.push(fallback);
      texts.push(`profile "${profile}" not in config → ${fallback.profile}`);
    }
    // What the model can load has changed since its Skills note: it gets a new one.
    const update = skillsUpdate(events, skills);
    if (update) {
      opened.log.append(update);
      events.push(update);
    }
    return { opened, events, notice: { text: texts.join(' · '), tone: texts.length > 1 ? ('warn' as const) : ('ok' as const) } };
  }

  // A new one is dropped again if its backend fails.
  async function open(loaded: Loaded, { which, started = false, start, id }: OpenWith = {}): Promise<Opened> {
    split ??= await createSplit();
    if (start || !autoConfigured) setAutoOn(start?.autoApprove ?? loaded.config.autoApprove);
    autoConfigured = true;
    // From the checkout's top level, also when started in a subdirectory.
    const skills = discoverSkills(topLevel(here), paths.home);
    const { notice, ...session } = which ? resume(loaded, which, started, skills) : create(loaded, start, skills, id);
    const { opened, events, profile, backend } = await connected(loaded, session, { which, start, id }, skills);
    const { dir, checkout, warning } = sessionDir(events, opened.id);
    const instruction = () => loaded.compactionInstruction();
    // One per opened session, also across a worktree's reopen.
    const background = createBackground({ dir: backgroundLogs(opened.id), record: store.backgroundRecord(opened.id) });
    return {
      id: opened.id,
      release: async () => {
        await background.stopAll();
        opened.release();
      },
      options: {
        backend, ...runningIn(loaded, dir, checkout, opened.id, profile, background), log: opened.log, events, notice: withFailed(withWarning(notice, warning)), instruction,
        compactor: compactor(loaded, profile, opened.id), policies, autoApprove, skills, background: exitsLogged(background, opened.log, () => store.read(opened.id)),
      },
    };
  }
  // The session on its profile's backend. Where that fails, a profile asked for by name stays; the default one or a
  // resumed session's gives way to one whose model runs now. A new session is dropped if it gets no backend.
  async function connected(loaded: Loaded, session: Session, how: OpenWith, skills: Skill[]) {
    const profile = fold(session.events).profile;
    try {
      return { ...session, profile, backend: await connect(loaded.profile(profile), session.opened.id) };
    } catch (e) {
      const other = how.which || how.start?.profile === undefined ? await runningProfile(loaded, profile) : null;
      if (!other) throw dropped(session, how, e);
      const moved = how.which ? fellBack(session, other) : (dropped(session, how), create(loaded, how.start, skills, how.id, other));
      const backend = await connect(loaded.profile(other), moved.opened.id).catch(e => Promise.reject(dropped(moved, how, e)));
      return { ...moved, profile: other, backend };
    }
  }
  // Released, and deleted unless resumed; the error it failed with.
  function dropped({ opened }: Session, { which }: OpenWith, error?: unknown) {
    opened.release();
    if (!which) store.delete(opened.id);
    return error;
  }
  function fellBack(session: Session, profile: string): Session {
    const fallback: SessionEvent = { type: 'ProfileFallback', profile };
    session.opened.log.append(fallback);
    return { ...session, events: [...session.events, fallback] };
  }
  // The first profile, in config order, whose server answers and runs its model now; null if none does.
  async function runningProfile(loaded: Loaded, failed: string): Promise<string | null> {
    const profiles = Object.keys(loaded.config.profiles)
      .filter(name => name !== failed)
      .map(name => loaded.profile(name))
      .filter(p => isSupported(p.backend));
    // Each server asked once, all at once.
    const lists = new Map<string, Promise<string[] | null>>();
    for (const p of profiles) {
      const key = `${p.backend} ${p.endpoint}`;
      if (!lists.has(key)) lists.set(key, servedModels(p));
    }
    for (const p of profiles) {
      const models = await lists.get(`${p.backend} ${p.endpoint}`)!;
      if (models && (p.model === undefined ? models.length > 0 : models.includes(p.model))) return p.name;
    }
    return null;
  }
  // The Gate logs the exits it hears of; without one listening (the Gate replaced on a switch, the sessions view) they
  // are logged here, so a resumed session still has them.
  function exitsLogged(registry: Background, log: SessionLog, events: () => SessionEvent[]): Processes {
    const listeners = new Set<Parameters<Processes['onExit']>[0]>();
    registry.onExit((pid, ended) => {
      const end = settled(events(), pid, ended);
      if (listeners.size) return listeners.forEach(l => l(pid, end));
      const exited = exitOf(events(), pid, end);
      if (exited) log.append(exited);
    });
    return {
      log: registry.log,
      stop: registry.stop,
      onExit: listener => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    };
  }
  // The checkout the session started in, from any worktree of the Project; the current one if that is gone, or for
  // older logs that name none.
  function checkoutFor(events: SessionEvent[]): { checkout: string; warning: string | null } {
    const started = checkoutOf(events);
    const now = started ? locateCheckout(started, project) : here;
    return now ? { checkout: now, warning: null } : { checkout: here, warning: `checkout ${tilde(started!)} gone – runs in ${tilde(here)}` };
  }
  // Where the session runs: its worktree, created again if it is gone; its checkout if that fails.
  function sessionDir(events: SessionEvent[], id: string): { dir: string; checkout: string; warning: string | null } {
    const { checkout, warning } = checkoutFor(events);
    if (!repository || !inWorktree(events)) return { dir: checkout, checkout, warning };
    try {
      return { dir: ensureWorktree(checkout, worktrees, id), checkout, warning };
    } catch (e) {
      return { dir: checkout, checkout, warning: `worktree: ${errorText(e)} – runs in ${checkout}` };
    }
  }
  // What depends on where the session runs: bash, websearch and Subagents, the arguments' root, the project, git.
  function runningIn(loaded: Loaded, dir: string, checkout: string, id: string, profile: string, background: Background): Pick<GateOptions, Running> {
    const git: Git = {
      branches: () => listBranches(dir),
      status: () => status(dir),
      switchBranch: name => switchBranch(dir, name),
      watch: onChange => watchHead(dir, onChange),
      worktree: on => (on ? ensureWorktree(checkout, worktrees, id) : checkout),
      // The Gate again, running in the session's directory now; its events as logged.
      reopen: notice => {
        const events = store.read(id);
        const at = sessionDir(events, id);
        options.onReopen({ ...runningIn(loaded, at.dir, at.checkout, id, profile, background), events, notice });
      },
    };
    return {
      runner: createRunner({
        cwd: dir,
        timeout: loaded.config.bash?.timeout ?? DEFAULT_TIMEOUT,
        background: { registry: background, wait: loaded.config.bash?.backgroundWait ?? DEFAULT_BACKGROUND_WAIT },
      }),
      searcher: createSearcher({ cwd: dir, timeout: SEARCH_TIMEOUT }),
      subagents: createSubagents({ cwd: dir, profile, config: loaded.config, registry: background, repository, worktrees, session: subagentSession }),
      approval: { split: split!, root: dir, readable: backgroundLogs(id), permissions: () => loaded.permissions },
      project: projectAt(dir, id, checkout),
      git: repository ? git : null,
    };
  }
  const withWarning = (notice: Status, warning: string | null): Status => (warning ? { text: `${notice.text} · ${warning}`, tone: 'warn' } : notice);
  function withFailed(notice: Status): Status {
    const text = failed.map(f => `policy ${f} – not loaded`);
    failed = [];
    return text.length ? { text: [notice.text, ...text].join(' · '), tone: 'warn' } : notice;
  }

  return {
    policies,
    repository,
    // The config as on disk now; null when there is none.
    config: () => loadConfig(paths),
    open,
    family,
    // Deletes a session and its Subagents' with their worktrees; the status texts for unmerged branches kept. Uncommitted
    // changes go only with force. Refused, with nothing removed, while one of them is open in another instance or, without
    // force, has uncommitted changes. Background Processes they still have (left by a crash since the start) are killed
    // first; their logs go with them.
    deleteSession(id: string, force = false): string[] {
      const ids = family(id);
      // A dirty worktree first: git refuses it before another one is removed.
      const byDirt = [...ids.filter(dirty), ...ids.filter(id => !dirty(id))];
      for (const id of ids) {
        if (store.locked(id)) throw new Error(`session ${id} is open in another resector instance`);
        reapOrphans(store.backgroundRecord(id));
      }
      const kept = byDirt.flatMap(id => dropWorktree(id, force));
      // The parent last: until then it names the others.
      for (const id of ids.toReversed()) {
        rmSync(backgroundLogs(id), { recursive: true, force: true });
        store.delete(id);
      }
      return kept;
    },
    // Whether deleting the session would lose uncommitted changes, also of its Subagents' worktrees.
    worktreeDirty: (id: string) => family(id).some(dirty),
    // Where a listed session started, when that is another checkout of the Project: its branch and directory.
    origin(events: SessionEvent[]): string | null {
      const started = checkoutOf(events);
      if (!started) return null;
      const now = locateCheckout(started, project);
      if (now === here) return null;
      if (!now) return `${tilde(started)} (gone)`;
      const { branch } = probeEnvironment(now);
      return `${branch ? `⎇ ${branch} in ` : ''}${tilde(now)}`;
    },
  };
}
