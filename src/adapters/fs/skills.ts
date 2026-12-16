// Skills on disk: SKILL.md folders in `.agents/skills/` and `.claude/skills/`, read once when a session opens. The
// project's, then the user's; a name clash lets the project's win, within one root `.claude/` over `.agents/`. Additional .md files in the folder are read as supplementary content. Paths a skill names
// in its folder become links to them.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { linkSkillFiles, parseSkill, type Skill, type SkillFile } from '../../core/skills/skills';
import { tilde } from './project';

// A directory's entries in a stable order; none if it cannot be read.
function namesIn(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

const textOf = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

// Folders under a root that hold skills, the later winning a name clash: `.agents/` is shared by coding agents,
// `.claude/` is more specific.
const SKILL_DIRS = ['.agents', '.claude'];

// The skills in a `<root>/<dot>/skills/` directory, one per subfolder (or link to one) holding a SKILL.md;
// unreadable ones skipped.
function skillsIn(root: string, dot: string, home: string): Skill[] {
  const dir = join(root, dot, 'skills');
  return namesIn(dir).flatMap(name => {
    const file = join(dir, name, 'SKILL.md');
    const text = textOf(file);
    if (text === null) return [];
    // Paths the skill names in its folder become links to them, under the folder as the model sees it (~/…).
    const folder = join(dir, name);
    const link = (s: string) => linkSkillFiles(s, tilde(folder, home), path => existsSync(join(folder, path)));
    const skill = parseSkill(text, tilde(file, home));
    return [{ ...skill, body: link(skill.body), files: supplementary(folder).map(f => ({ ...f, content: link(f.content) })) }];
  });
}

// The .md files in a skill folder other than SKILL.md.
const supplementary = (folder: string): SkillFile[] =>
  namesIn(folder)
    .filter(name => name.endsWith('.md') && name !== 'SKILL.md')
    .flatMap(name => {
      const text = textOf(join(folder, name));
      return text === null ? [] : [{ name, content: text.trim() }];
    });

// The project's skills, then the user's (`~/.agents/skills/`, `~/.claude/skills/`); on a name clash the project's
// wins, within one root `.claude/` over `.agents/`, within one directory the last folder by name.
export function discoverSkills(projectRoot: string, home: string): Skill[] {
  const byName = new Map<string, Skill>();
  for (const root of [home, projectRoot])
    for (const dot of SKILL_DIRS) for (const s of skillsIn(root, dot, home)) byName.set(s.name, s);
  return [...byName.values()];
}
