// The one screen: header band · block table · preview · prompt band · footer.
import { decodePasteBytes, type MouseEvent, type PasteEvent, type Renderable, type ScrollBoxRenderable, type TextareaRenderable } from '@opentui/core';
import { useKeyboard, usePaste, useRenderer, useTerminalDimensions } from '@opentui/solid';
import { createEffect, createMemo, createSignal, on, onCleanup, Show } from 'solid-js';
import type { Verdict } from '../core/approval/approval';
import { Dock, type DockLayout, createDockControl } from './dock-view';
import type { Compaction } from '../gate';
import { createScreen, type ScreenOptions } from './screen';
import { around } from './format';
import { backgroundText, count } from '../gate/text';
import { FilterLine, Header } from './header';
import { dockMode, type KeyMode, keysOf } from './hints';
import { createKeys, modifierOf } from './keys';
import { Band, ErrorBand, errorBandLines, Footer, footerLines, footerText, inputLinesOf, PromptBand, promptLines } from './parts';
import { type Pointer, setPointer } from './pointer';
import { Checks, Found, Preview, ReferenceHint, type Shown } from './preview';
import { createFind } from './find';
import { CompactionMeta, type Mode, PromptMeta, statusOf } from './prompt';
import { createSuggestions, Suggestions } from './suggestions';
import { BlockTable, createRows, isSelected, type Row, SPINNER } from './table';
import { ACCENT, BG, BORDER, FAINT, KIND_COLOR, MUTED, PANEL_BG, TEXT, TONE } from './theme';

// How often a running Background Process's log is read for the preview (ms).
const LOG_POLL = 250;

export function App(props: ScreenOptions & { onQuit: () => void }) {
  const gate = createScreen(props);
  const renderer = useRenderer();
  const size = useTerminalDimensions();
  const [mode, setMode] = createSignal<Mode>('context');
  const [draft, setDraft] = createSignal('');
  const [tick, setTick] = createSignal(0);
  const timer = setInterval(() => gate.busy() && setTick(tick() + 1), 80);
  onCleanup(() => clearInterval(timer));

  // Read by the table, the preview and the selection many times a frame: built once per change.
  const rows = createMemo(createRows(gate, tick));
  // A running Background Process's log, read again and again while its Tool Result is selected: the preview shows it live.
  const [polled, setPolled] = createSignal(0);
  const poll = setInterval(() => {
    const row = selectedRow();
    if (row?.kind === 'Tool Result' && !row.live && gate.backgroundLog(row.id)?.running) setPolled(polled() + 1);
  }, LOG_POLL);
  onCleanup(() => clearInterval(poll));

  // The project's files, listed when the input opens: @path completion.
  const [files, setFiles] = createSignal<string[]>([]);
  createEffect(on(mode, m => m === 'input' && setFiles(props.project.list())));
  const suggest = createSuggestions(gate, draft, mode, files);
  const { suggestions, suggestion } = suggest;
  const editDraft = (text: string) => {
    setDraft(text);
    suggest.reset();
  };
  const choose = () => {
    const { draft: completed, run, stay, label } = suggestion()!;
    if (run === null) return editDraft(completed);
    if (gate.busy()) return;
    gate.submit(run);
    // A switch keeps the menu open: its line now says the new state.
    if (stay) suggest.keep(label);
    else leaveInput();
  };
  const suggestionKeys: Record<string, () => void> = {
    up: () => suggest.move(-1),
    down: () => suggest.move(1),
    tab: () => editDraft(suggestion()!.draft),
    return: choose,
  };

  const leaveInput = () => {
    setDraft('');
    setMode('context');
  };
  // `/` and `@` in the Context start a command or a file reference in the input line.
  const startInput = (text: string) => () => {
    editDraft(text);
    setMode('input');
  };
  // The preview scrolls on its own; a newly selected block starts at its top.
  let preview: ScrollBoxRenderable | undefined;
  // About a third of the screen, or the height dragged with the mouse: the kind line, at least 2 lines of content,
  // at least one block row above.
  const [draggedHeight, setDraggedHeight] = createSignal<number>();
  const previewHeight = () => Math.max(3, Math.min(draggedHeight() ?? Math.floor((size().height - 6) / 3), beside() - 1));
  // Dragging the line above the preview: where the drag began and the height then.
  const [resizing, setResizing] = createSignal<{ y: number; height: number }>();
  const [overHandle, setOverHandle] = createSignal(false);
  const dragging = () => !!resizing();
  const startResize = (event: MouseEvent) => {
    setResizing({ y: event.y, height: previewHeight() });
    event.preventDefault();
  };
  const resize = (event: MouseEvent) => {
    const r = resizing();
    if (r) setDraggedHeight(Math.max(3, Math.min(r.height + r.y - event.y, beside() - 1)));
  };
  const endResize = () => setResizing(undefined);
  // The mouse pointer says what a press does there: select text in the preview, move the split on its handle.
  const [overPreview, setOverPreview] = createSignal(false);
  const within = (target: Renderable | null, container?: Renderable) => {
    for (let r = target; r; r = r.parent) if (r === container) return true;
    return false;
  };
  const pointer = (): Pointer => (dragging() || overHandle() ? 'row-resize' : overPreview() ? 'text' : 'arrow');
  createEffect(() => setPointer(renderer, pointer()));
  onCleanup(() => setPointer(renderer));
  const scrollPreview = (lines: number) => preview?.scrollBy(lines);
  // A page keeps one line of the last: the band shows previewHeight() less the kind line.
  const previewPage = () => Math.max(1, previewHeight() - 2);
  // A running Background Process's log follows its end, as tail -f does, until scrolled up.
  const tailing = () => !!selectedRow() && !!logOf(selectedRow()!)?.running;
  createEffect(on(gate.selected, () => (tailing() ? preview?.scrollTo(preview.scrollHeight) : preview?.scrollTo(0))));

  // Compaction: writing the instruction, then the Gate locked on the proposal.
  // A memo: `on(phase)` must fire on a phase change only, not on every update of the Compaction.
  const phase = createMemo(() => gate.compacting()?.phase);
  // The dock takes the keys; a Compaction under way keeps them.
  const docked = createDockControl(gate, { draft, editDraft, leaveInput, startInput, compacting: () => !!phase(), scrollPreview, previewPage, onQuit: props.onQuit });
  // The instruction line starts empty, on `i` or when blocked with the draft of the last run.
  createEffect(on(phase, p => p === 'instruction' && editDraft(gate.compacting()!.draft)));
  createEffect(() => phase() === 'instruction' && gate.measure(draft()));
  // Find: the term in the prompt band, the selection on its occurrence, the preview at its line.
  const find = createFind(gate);
  // The occurrences of Find in one block; none while Find is closed.
  const foundIn = (id: number) => (find.open() ? find.found().filter(o => o.id === id) : []);
  const startFind = () => {
    find.start();
    setMode('find');
  };
  const findKeys: Record<string, () => void> = {
    return: find.next,
    'shift+return': find.previous,
    escape: () => {
      find.close();
      setMode('context');
    },
  };
  createEffect(on(find.current, o => {
    const row = selectedRow();
    if (!o || !row || row.id !== o.id) return;
    preview?.scrollTo(row.content.slice(0, o.at).split('\n').length - 1);
  }));
  const keyMaps = createKeys(gate, { draft, editDraft, setMode, leaveInput, startInput, startFind, scrollPreview, previewPage, onQuit: props.onQuit });

  // What a key does: the command suggestions win while any are shown; a Compaction under review locks the Gate.
  function actionOf(key: string, name: string) {
    const onSuggestion = suggestion() ? suggestionKeys[key] : undefined;
    if (onSuggestion) return onSuggestion;
    // By full name: shift+Enter breaks the line, plain Enter sends.
    if (phase() === 'instruction') return keyMaps.instruction[name];
    if (docked.open()) return docked.keyOf(key, name);
    if (mode() === 'find') return findKeys[name];
    return mode() !== 'context' ? keyMaps.input[name] : keyMaps.gateAction(name);
  }
  useKeyboard(key => {
    const action = actionOf(key.name, modifierOf(key) + key.name);
    // Handled here only: `/`, `@`, `i` must not also type into the input they focus, Tab not reach it.
    if (action) key.preventDefault();
    action?.();
  });

  const idle = () => {
    if (docked.open() && docked.peeking()) return { text: 'the model asks – any key goes back to the question', fg: MUTED };
    if (docked.open()) return { text: 'the model asks – choose above, or own answer to write it here', fg: MUTED };
    if (!phase()) return { text: 'Tab to write · Enter sends the Context', fg: MUTED };
    const review = gate.review();
    if (review) return { text: `◇ ${review.tokens}`, fg: review.over ? TONE.error : TEXT };
    return { text: `◇ proposal for ${count(gate.compacting()!.sources.length, 'block')} – the Context is locked until accepted or discarded`, fg: MUTED };
  };
  const width = () => size().width;
  const status = () => statusOf(gate, SPINNER[tick() % SPINNER.length]!);
  // An error has its own band; the footer then shows only the hints.
  const error = () => (status()?.tone === 'error' ? status()!.text : null);
  const footerStatus = () => (error() === null ? status() : null);
  const running = () => backgroundText(gate.runningInBackground());
  const keyMode = (): KeyMode => (docked.open() ? (docked.peeking() ? 'peek' : dockMode(docked.state()!, docked.typingOwn())) : (phase() ?? mode()));
  const keys = () => keysOf(gate, suggestion() ? (suggestion()!.run === null ? 'complete' : suggestion()!.stay ? 'toggle' : 'suggest') : keyMode(), error() !== null);
  const errorLines = () => (error() === null ? 0 : errorBandLines(error()!, width()) + 1);
  // Lines for block rows and the preview's band: the screen less header band, filter line, column header, Template, error band,
  // suggestions, prompt band and footer. Preview and error band have a blank line above, the prompt band too. Lines never shrink,
  // so rows cannot overlap.
  // The band in the preview's place: the dock grows past the preview's height when it needs to, leaving one block row;
  // the preview again while reading older rows.
  const beside = () =>
    size().height - 2 - 2 - (gate.hiding() ? 1 : 0) - 1 - errorLines() - 1 - suggest.shown().length - footerLines(footerText(footerStatus()?.text ?? '', running()), keys(), width()) - promptLines(inputLines());
  const dockLayout = createMemo(() => (docked.open() && !docked.peeking() && docked.state() ? docked.layout(width() - 2, Math.max(previewHeight(), beside() - 1)) : null));
  const dockLines = () => {
    const l = dockLayout();
    return l ? l.lines.length + (l.above || l.below ? 1 : 0) : 0;
  };
  const bandHeight = () => Math.max(previewHeight(), dockLines());
  const capacity = () => Math.max(1, beside() - bandHeight());
  // The rows shown: a window around the selection.
  const visibleRows = () => around(rows(), rows().findIndex(r => isSelected(gate, r)), capacity());
  // The own answer in the prompt band: one line.
  const draftInput = () => (
    <input
      focused
      value={draft()}
      onInput={editDraft}
      flexGrow={1}
      backgroundColor={PANEL_BG}
      focusedBackgroundColor={PANEL_BG}
      textColor={TEXT}
      focusedTextColor={TEXT}
      cursorColor={ACCENT}
    />
  );
  // The draft or the Compaction instruction: several lines, pasted or broken with shift+Enter.
  const writing = () => mode() === 'input' || phase() === 'instruction';
  const answering = () => docked.open() && docked.typingOwn();
  const inputLines = () => (writing() ? inputLinesOf(draft()) : 1);
  const [area, setArea] = createSignal<TextareaRenderable>();
  // The textarea keeps its own text: a draft set from outside (on opening, completion) goes in with the cursor at its end.
  createEffect(() => {
    const text = draft();
    const a = area();
    if (!a || a.isDestroyed || a.plainText === text) return;
    a.setText(text);
    a.cursorOffset = text.length;
  });
  // Files dropped onto the input go in as their @path references, apart from the text before them.
  const pasteInto = (event: PasteEvent) => {
    const references = mode() === 'input' && !phase() ? gate.dropped(decodePasteBytes(event.bytes)) : null;
    if (references === null) return;
    event.preventDefault();
    const a = area()!;
    const before = a.plainText.slice(0, a.cursorOffset);
    a.insertText(`${before && !/\s$/.test(before) ? ' ' : ''}${references} `);
  };
  // Dropped onto the Context, they open the input with their references.
  usePaste(event => {
    if (mode() !== 'context' || phase() || docked.open()) return;
    const references = gate.dropped(decodePasteBytes(event.bytes));
    if (references !== null) startInput(`${references} `)();
  });
  const draftArea = (placeholder?: string) => (
    <textarea
      ref={setArea}
      focused
      onPaste={pasteInto}
      onContentChange={() => editDraft(area()!.plainText)}
      keyBindings={[{ name: 'return', shift: true, action: 'newline' }]}
      wrapMode="none"
      placeholder={placeholder}
      placeholderColor={FAINT}
      flexGrow={1}
      backgroundColor={PANEL_BG}
      focusedBackgroundColor={PANEL_BG}
      textColor={TEXT}
      focusedTextColor={TEXT}
      cursorColor={ACCENT}
    />
  );
  // Live rows stream and have no block yet.
  const blockOf = (row: Row) => (row.live ? undefined : gate.reviewed().find(b => b.id === row.id));
  // A Tool Result's Background Process log; null for any other row.
  const logOf = (row: Row) => (polled(), row.kind === 'Tool Result' && !row.live ? gate.backgroundLog(row.id) : null);
  const shown = (row: Row): Shown => {
    const block = blockOf(row);
    return { kind: row.kind, content: row.content, tool: block?.tool, file: block?.file, live: row.live, root: props.approval.root };
  };
  const selectedRow = () => rows().find(r => isSelected(gate, r));
  // Copy on select: the text selected with the mouse goes to the clipboard on release.
  const copySelection = () => {
    endResize();
    const text = renderer.getSelection()?.getSelectedText();
    if (!text) return;
    gate.copy(text);
    renderer.clearSelection();
  };

  return (
    <box flexDirection="column" width="100%" height="100%" backgroundColor={BG} onMouseDrag={resize} onMouseUp={copySelection} onMouseMove={event => setOverPreview(within(event.target, preview))}>
      <Header gate={gate} width={width()} />
      <Show when={gate.hiding()}>
        <FilterLine gate={gate} />
      </Show>
      <BlockTable gate={gate} rows={rows()} visible={visibleRows()} width={width()} onWheel={docked.peek} found={find.open() ? new Set(find.found().map(o => o.id)) : undefined} />
      <box flexDirection="column" height={bandHeight() + 1} flexShrink={0}>
        <Show when={dockLayout()}>
          {(layout: () => DockLayout) => (
            <>
              <text selectable={false} flexShrink={0}> </text>
              <Band color={ACCENT} lines={dockLines()}>
                <Dock layout={layout()} />
              </Band>
            </>
          )}
        </Show>
        <Show when={!dockLayout() && selectedRow()}>
          {(row: () => Row) => (
            <>
              {/* The handle to drag: not selectable, as a selection would start instead; shown only while pointed at or dragged. */}
              <box height={1} flexShrink={0} onMouseDown={startResize} onMouseOver={() => setOverHandle(true)} onMouseOut={() => setOverHandle(false)}>
                <text selectable={false} fg={BORDER}>{(overHandle() || dragging() ? '▄' : ' ').repeat(width())}</text>
              </box>
              <Band color={KIND_COLOR[row().kind]} lines={previewHeight()}>
                <text flexShrink={0}>
                  <strong>
                    <span style={{ fg: KIND_COLOR[row().kind] }}>{row().kind}</span>
                  </strong>
                  <span style={{ fg: MUTED }}>{`  #${row().n}${row().heading ? ` · ${row().heading}` : row().live ? '' : ` · ${row().tokens} tokens`}`}</span>
                </text>
                <scrollbox ref={preview} flexGrow={1} stickyScroll={tailing()} stickyStart="bottom">
                  <Show when={row().dropped}>
                    <text fg={TONE.warn}>✂ dropped by the chat template – sent, but 0 tokens reach the model</text>
                  </Show>
                  <Show when={!row().live && !gate.running() && gate.nextCall()?.id === row().id && gate.verdict(gate.nextCall()!)}>
                    {(verdict: () => Verdict) => <Checks verdict={verdict()} />}
                  </Show>
                  <ReferenceHint block={blockOf(row())} />
                  <Show when={foundIn(row().id).length > 0} fallback={<Preview shown={shown(row())} />}>
                    <Found content={row().content} found={foundIn(row().id)} length={find.term().length} current={find.current()?.at} />
                  </Show>
                  {/* What was sent above, the Background Process's log below it: the log is not sent. */}
                  <Show when={logOf(row())}>
                    {(log: () => { path: string; text: string; running: boolean }) => (
                      <>
                        <text fg={MUTED}>{`\nlog ${log().path} · ${log().running ? 'running' : 'ended'} · not sent`}</text>
                        <Preview shown={{ ...shown(row()), content: log().text.replace(/\n$/, '') }} />
                      </>
                    )}
                  </Show>
                </scrollbox>
              </Band>
            </>
          )}
        </Show>
      </box>
      <Show when={error()}>
        {(text: () => string) => (
          <>
            <text selectable={false} flexShrink={0}> </text>
            <ErrorBand text={text()} width={width()} />
          </>
        )}
      </Show>
      <text selectable={false} flexShrink={0}> </text>
      <Suggestions suggestions={suggest.shown()} chosen={suggest.shownChosen()} />
      <PromptBand
        inputLines={inputLines()}
        meta={
          <Show when={docked.open()} fallback={<Show when={gate.compacting()} fallback={<PromptMeta mode={mode()} />}>{(c: () => Compaction) => <CompactionMeta gate={gate} compaction={c()} />}</Show>}>
            <span style={{ fg: KIND_COLOR['Tool Result'] }}>Tool Result</span>
            <span style={{ fg: MUTED }}>  the answer, written by you</span>
          </Show>
        }
      >
        <Show when={answering() || mode() === 'find'} fallback={
          <Show when={writing()} fallback={<text selectable={false} fg={idle().fg}>{idle().text}</text>}>
            <box flexDirection="row" flexGrow={1}>
              <Show when={phase() === 'instruction'}>
                <text selectable={false} fg={ACCENT} flexShrink={0}>{'instruction > '}</text>
              </Show>
              {draftArea(phase() === 'instruction' ? gate.defaultInstruction() : undefined)}
            </box>
          </Show>
        }>
          <Show when={mode() === 'find'} fallback={
            <box flexDirection="row" flexGrow={1}>
              <text selectable={false} fg={ACCENT} flexShrink={0}>{'answer > '}</text>
              {draftInput()}
            </box>
          }>
            <box flexDirection="row" flexGrow={1}>
              <text selectable={false} fg={ACCENT} flexShrink={0}>{'find > '}</text>
              <input focused value={find.term()} onInput={find.type} flexGrow={1} backgroundColor={PANEL_BG} focusedBackgroundColor={PANEL_BG} textColor={TEXT} focusedTextColor={TEXT} cursorColor={ACCENT} />
              <text selectable={false} fg={find.found().length ? MUTED : TONE.warn} flexShrink={0}>{find.counter()}</text>
            </box>
          </Show>
        </Show>
      </PromptBand>
      <Footer status={footerStatus()} running={running()} hints={keys()} width={width()} />
    </box>
  );
}
