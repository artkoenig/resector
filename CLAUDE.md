# resector

TUI harness for local LLMs (Bun + TypeScript, UI with OpenTUI/Solid). No build step: Bun runs the TypeScript directly (`src/main.ts`).

## Commands

- `bun run typecheck` — tsc, ~1 s.
- `bun test --only-failures` — all tests, `bun test <file>` for one file, `bun test <file> -t "<name part>"` for single tests.
- UI tests render real frames and wait on a fake backend; a rare timeout is flaky — rerun that file once before debugging.

## Layout

- `src/core/` — domain logic, no I/O. One folder per concept (`approval`, `cache`, `compaction`, `config`, `context`, `find`, `log`, `notes`, `palette`, `policy`, `render`, `session`, `skills`, `tokens`, `tools`). No ports: it calls nothing. `tools/`: `catalog.ts` (tool definitions, Tools Block content), `call.ts` (parse a Tool Call, its arguments, a run's result), `question.ts`, `answer.ts` (the model's answer). `policy/`: `policy.ts` (the contract: blocks, operations, `Situation`), `plan.ts` (what a run changes), `apply.ts` (running a policy).
- `src/adapters/` — I/O: model servers (`backend/`), bash runner, file system, git, session store, clipboard, editor, search.
- `src/gate/` — the Review Gate (ADR 0003): the request cycle as feature slices over a shared `kernel.ts`, composed in `index.ts` (each slice returns `{ api, ...internal }`, the facade spreads every `api`); slash commands in `commands.ts`; the ports adapters implement (`Backend`, `Runner`, `Editor`, `SessionLog`, `Clipboard`, `Terminal`) in `ports.ts`, the rest of its options and `View` (the view's selection it acts on) in `types.ts`, its texts (titles, token numbers, errors) in `text.ts`. `review.ts`: the Context as the Gate shows it (removed blocks struck through, changes since the last request, titles) on top of `fold`, which yields only the blocks sent next. Imports neither adapters nor `ui/`; adapters import only `ports.ts` (`bun run depcruise`). `headless.ts`: the Headless Run (`run` → `Outcome`), the Tool Loop driven without the Review Gate. `minimal-view.ts`: the `View` without a screen (rows = blocks sent next). Workflow unit tests per slice (`tool-loop.test.ts`, `policy.test.ts`, `send.test.ts`, …) on `gate.harness.ts`: scripted backend and runner, the minimal view.
- `src/compose/` — the wiring outside any view, shared by the TUI and runs without it: `workspace.ts` (config and Context Policies, opening a new or resumed Session, where it runs, its ports). Imports adapters, gate and core, never `ui` or `cli`.
- `src/cli/` — runs without the TUI: `run.ts` (`resector -p`, the Headless Run: a new Session, the Gate on the minimal view, the answer on stdout, the outcome as exit code; `processIo`: what it uses of the process; a Subagent's summary prompt and its report to the parent). Tested end to end on its own `Io`, and as a process for stdin, Ctrl-C and the exit code (`run.test.ts`).
- `src/ui/` — the terminal UI:
  - `screen.ts` — the main screen's state: the Gate plus `selection.ts` (rows, selection, marks, Kind Filters); `find.ts` (Find: term, occurrences, the current one).
  - `app.tsx` — composition of the main screen; its parts: `table.tsx`, `header.tsx`, `prompt.tsx`, `suggestions.tsx`, `dock-view.tsx`, `preview.tsx`; key maps in `keys.ts` (`CONTEXT_KEYS`: one table for the Context's keys and their footer hints), key hints in `hints.ts`.
  - `parts.tsx` (header, prompt band, footer), `format.ts` (view helpers: flags, cells), `launch.tsx`/`start.tsx` (startup), `setup.tsx`, `sessions.tsx`, `dock.ts` (Question dock), `theme.ts`.
- `test/` — shared test support: fake model servers (`fake-llamacpp.ts`, `fake-omlx.ts`), `frames.ts` (`frameMatching`), `requests.ts`, golden fixtures, `property.ts` (property-based tests: `forAll` with generators and shrinking; `PROPERTY_SEED=random` / `PROPERTY_RUNS=<n>` to explore beyond the fixed seed).
- Every module has its tests next to it: `x.ts` → `x.test.ts`. The first comment line of each file says what it is.

## Tests

- Workflow behaviour (what is logged, sent, run; status texts) is tested at the Gate (`src/gate/*.test.ts`); UI tests check what frames show and key wiring.
- UI tests are split by feature (`src/ui/app.<feature>.test.tsx`, `launch.test.tsx`, `launch.sessions.test.tsx`). Shared helpers (`start`, `write`, `press`, `escape`, …) live in `app.harness.tsx` / `launch.harness.tsx`; each test file calls `useHarness()`. Helpers used by one file only stay near its tests. Copy the pattern of a neighbouring test instead of studying the helpers.
- When behaviour changes, change the tests that assert the old behaviour; keep test names describing the behaviour.
- Do not work out expected UI text from the code. Write the test with your best guess and run it: frames are 80×20, long texts wrap, and a `frameMatching` that finds nothing fails with the last frame printed; take the actual text from there.
- The fake servers answer only with what the test passes to `start()`; for everything else the app uses its defaults.

## Conventions

- Code, identifiers and comments in English; comments are short and say why.
- Match the style of the surrounding code; no new dependencies.

## Agent skills

### Issue tracker

GitHub Issues in `artkoenig/resector` via `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md` + `docs/adr/` at repo root. See `docs/agents/domain.md`.
