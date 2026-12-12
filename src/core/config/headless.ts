// The settings a Headless Run starts with: the config's headless section, overridden by the flags, checked against
// what exists.
import type { Config, Headless } from './config';

// Marks a Subagent's environment: `start` for the Headless Run that is the Subagent, `inside` for what it starts.
export const SUBAGENT_ENV = 'RESECTOR_SUBAGENT';
// The id its parent Session picked for a Subagent's Session.
export const SUBAGENT_SESSION_ENV = 'RESECTOR_SUBAGENT_SESSION';

// Flags of `resector -p`: the headless section's keys, Auto-approve, which the config sets for the TUI too, and the
// System prompt's text instead of the profile's file.
export type Flags = Headless & { autoApprove?: boolean; systemPrompt?: string };
export type Settings = Headless & { autoApprove: boolean; systemPrompt?: string };
// What exists: Context Policies loaded, tools in the catalog, whether the run is in a git repository.
export type Known = { policies: string[]; tools: string[]; repository: boolean };

// Unknown names are a usage error listing the valid ones; so is a worktree where none can be made.
export function headlessSettings(config: Config, flags: Flags, known: Known): Settings | { usage: string } {
  const settings: Settings = { ...config.headless, ...defined(flags), autoApprove: flags.autoApprove ?? config.autoApprove };
  const usage = [
    unknownNames(['profile', 'profiles'], [settings.profile], Object.keys(config.profiles)),
    unknownNames(['policy', 'policies'], [settings.policy], [...known.policies, 'off']),
    unknownNames(['tools', 'tools'], settings.tools ?? [], known.tools),
    settings.worktree && !known.repository ? 'worktree: not a git repository' : null,
  ].find(u => u !== null);
  return usage ? { usage } : settings;
}

// The names given that are not valid, listing the valid ones; null when all are (or none is given).
export function unknownNames([one, all]: [string, string], given: (string | undefined)[], valid: string[]): string | null {
  const bad = given.filter(n => n !== undefined && !valid.includes(n));
  return bad.length ? `unknown ${one} ${bad.join(', ')} (${all}: ${valid.join(', ')})` : null;
}

// A flag not given leaves the config's value.
const defined = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
