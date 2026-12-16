// UI tests: /sessions looks up what is slow to work out once per session, not on every move of the selection.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testRender } from '@opentui/solid';
import { frameMatching } from '../../test/frames';
import { openSessionStore } from '../adapters/store/sessions';
import { encodeEvent } from '../core/log/codec';
import { titled } from './launch.harness';
import { Sessions } from './sessions';

let ui: Awaited<ReturnType<typeof testRender>>;
afterEach(() => ui.renderer.destroy());

test('moving the selection asks for no profile window and no origin again', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sessions-'));
  for (let i = 0; i < 10; i++) writeFileSync(join(dir, `ses_${i}.jsonl`), titled('local', `task ${i}`).map(encodeEvent).join(''));
  const windows: string[] = [];
  const origins: string[] = [];
  ui = await testRender(
    () => (
      <Sessions
        store={openSessionStore(dir)}
        current={() => ''}
        profiles={['local']}
        windowOf={profile => (windows.push(profile), 2000)}
        open={async () => {}}
        create={async () => {}}
        remove={async () => ''}
        subagents={() => 0}
        worktreeDirty={() => false}
        origin={s => (origins.push(s.id), null)}
        rename={() => {}}
        back={() => {}}
      />
    ),
    { width: 80, height: 20 },
  );
  const first = (await frameMatching(ui, f => f.includes('Preview · '))).match(/Preview · (ses_\d)/)![1]!;
  for (let i = 0; i < 3; i++) {
    ui.mockInput.pressArrow('down');
    await ui.flush();
  }
  for (let i = 0; i < 3; i++) {
    ui.mockInput.pressArrow('up');
    await ui.flush();
  }
  await frameMatching(ui, f => f.includes(`Preview · ${first}`));
  expect(origins.length).toBeGreaterThan(1);
  expect(windows).toEqual(['local']);
  expect(new Set(origins).size).toBe(origins.length);
});
