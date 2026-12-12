// Session store: the project's Session Logs in one directory, `<id>.jsonl` plus `<id>.lock`
// holding the pid of the process that has the session open, and `<id>.background`, the record of its running
// Background Processes (written by adapters/bash/background).
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeLog, encodeEvent } from '../../core/log/codec';
import type { SessionEvent } from '../../core/log/events';
import type { SessionLog } from '../../gate/ports';
import type { ConfigPaths } from '../fs/config';
import { summarize, type SessionRef, type SessionSummary } from '../../core/session/session';
import { createSessionLog, projectSessionsDir } from './session-log';

export type StoredSession = SessionSummary & { id: string; updated: Date; locked: boolean; events: SessionEvent[] };
export type OpenSession = { id: string; events: SessionEvent[]; log: SessionLog & { path: string }; release: () => void };
export type SessionStore = ReturnType<typeof openSessionStore>;

// A session's id from the time it is made at.
export const sessionId = (at: number) => `ses_${at.toString(36)}`;
const newId = () => sessionId(Date.now());

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function openSessionStore(dir: string, { id = newId } = {}) {
  const logPath = (id: string) => join(dir, `${id}.jsonl`);
  const lockPath = (id: string) => join(dir, `${id}.lock`);
  const recordPath = (id: string) => join(dir, `${id}.background`);
  const read = (id: string): SessionEvent[] => decodeLog(readFileSync(logPath(id), 'utf8'));

  // Locked = held by another live process; a lock of a dead process is stale.
  function lockedByOther(id: string): boolean {
    if (!existsSync(lockPath(id))) return false;
    const pid = Number(readFileSync(lockPath(id), 'utf8'));
    return pid !== process.pid && alive(pid);
  }
  function refuseLocked(id: string) {
    if (lockedByOther(id)) throw new Error(`session ${id} is open in another resector instance`);
  }
  // Created exclusively, so two instances starting at once cannot both hold it; a stale lock is replaced.
  function takeLock(id: string) {
    mkdirSync(dir, { recursive: true });
    try {
      writeFileSync(lockPath(id), String(process.pid), { flag: 'wx' });
    } catch {
      refuseLocked(id);
      rmSync(lockPath(id), { force: true });
      writeFileSync(lockPath(id), String(process.pid), { flag: 'wx' });
    }
  }
  function lock(id: string): OpenSession {
    takeLock(id);
    // Ctrl+C exits without the UI's quit: the lock goes with the process.
    const release = () => {
      process.off('exit', release);
      rmSync(lockPath(id), { force: true });
    };
    process.on('exit', release);
    const events = existsSync(logPath(id)) ? read(id) : [];
    return { id, events, log: createSessionLog(dir, id), release };
  }

  // The id of an existing session.
  function resolve(ref: SessionRef): string {
    const id = ref === true ? store.list()[0]?.id : ref;
    if (!id) throw new Error('no session in this project');
    if (!existsSync(logPath(id))) throw new Error(`no session ${id}`);
    return id;
  }

  const store = {
    // Where the Session Logs are.
    dir,
    list(): StoredSession[] {
      if (!existsSync(dir)) return [];
      return readdirSync(dir)
        .filter(f => f.endsWith('.jsonl'))
        .map(f => {
          const id = f.slice(0, -'.jsonl'.length);
          const events = read(id);
          return { id, ...summarize(events), updated: statSync(logPath(id)).mtime, locked: lockedByOther(id), events };
        })
        .sort((a, b) => b.updated.getTime() - a.updated.getTime());
    },
    // as: the id picked for it (a Subagent's, by its parent Session).
    create(as?: string): OpenSession {
      if (as !== undefined && existsSync(logPath(as))) throw new Error(`session ${as} exists`);
      return lock(as ?? id());
    },
    // An id to pick for a new Session: no Session has it, and nothing `taken` (a worktree left behind).
    vacant(taken: (id: string) => boolean, from = Date.now()): string {
      const free = (id: string) => !existsSync(logPath(id)) && !lockedByOther(id) && !taken(id);
      for (let at = from; ; at++) if (free(sessionId(at))) return sessionId(at);
    },
    open: (ref: SessionRef): OpenSession => lock(resolve(ref)),
    read: (id: string) => read(resolve(id)),
    exportLog: (ref: SessionRef): string => readFileSync(logPath(resolve(ref)), 'utf8'),
    // For a session not open here, e.g. a rename in /sessions.
    append(id: string, event: SessionEvent) {
      refuseLocked(id);
      appendFileSync(logPath(id), encodeEvent(event));
    },
    delete(id: string) {
      refuseLocked(id);
      rmSync(logPath(id), { force: true });
      rmSync(lockPath(id), { force: true });
      rmSync(recordPath(id), { force: true });
    },
    has: (id: string) => existsSync(logPath(id)),
    locked: lockedByOther,
    backgroundRecord: recordPath,
    // The sessions with a record no live instance holds: their Background Processes outlived a crash.
    orphaned(): string[] {
      if (!existsSync(dir)) return [];
      return readdirSync(dir)
        .filter(f => f.endsWith('.background'))
        .map(f => f.slice(0, -'.background'.length))
        .filter(id => !lockedByOther(id));
    },
  };
  return store;
}

export const projectSessionStore = (paths: ConfigPaths) => openSessionStore(projectSessionsDir(paths));
