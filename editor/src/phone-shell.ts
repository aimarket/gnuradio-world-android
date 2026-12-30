// The editor's frame on a phone. Upstream shows its desktop frame there: a menu
// bar and a toolbar that run off the screen, a row of tabs and a run bar, 270 of
// 792 px before the first plot. Here one bar of 48 px does all of it:
//
//   stopped   ←  title of the flowgraph            undo   Run    ⋮
//   running   ←  [ Flowgraph | Plots ]             full   Stop   ⋮
//
// ⋮ opens a sheet with every menu of the desktop. A selected block brings up a
// bar with what one does to a block. All of it works through functions main.ts
// passes in, and is only on the screen while html.phone is set.
import type { MenuItem, TopMenu } from './app-chrome';
import type { WorkspaceTab } from './workspace-tabs';
import { icon, type IconName } from './phone-icons';

export interface Action {
  label: string;
  icon?: IconName;
  run(): void;
  enabled?: boolean;
  danger?: boolean;
  /** Why it is grey: said when it is tapped. */
  reason?: string;
}

export interface SelectionInfo {
  title: string;
  actions: Action[];
  more?: Action[];
}

export interface PhoneShellDeps {
  narrow: MediaQueryList;
  embedded: boolean;
  menus(): TopMenu[];
  title(): string;
  openTitle(): void;
  quick(): Action[];
  selection(): SelectionInfo | null;
  running(): boolean;
  canRun(): boolean;
  run(): void;
  stop(): void;
  canUndo(): boolean;
  undo(): void;
  activeTab(): WorkspaceTab;
  activateTab(tab: WorkspaceTab): void;
  hasRecordingTabs(): boolean;
  /** Does the running flowgraph print its results? Then the console stays beside the plots. */
  printsText(): 'no' | 'also' | 'only';
  zoom(): number;
  zoomBy(factor: number): void;
  zoomToFit(): void;
  openPalette(): void;
  paletteOpen(): boolean;
  closePalette(): void;
  consoleOpen(): boolean;
  toggleConsole(): void;
  /** What Escape does; returns whether something was open. */
  escape(): boolean;
}

interface NativeApp { leave?(): void; fullScreen?(on: boolean): void }
const native = (): NativeApp | undefined => (window as any).GnuRadioApp;
const byId = (id: string) => document.getElementById(id)!;

function button(id: string, label: string, html: string, onTap: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button'; b.id = id; b.innerHTML = html;
  b.setAttribute('aria-label', label);
  b.addEventListener('click', onTap);
  return b;
}

function box(className: string, ...children: (Node | string)[]): HTMLDivElement {
  const d = document.createElement('div');
  d.className = className; d.append(...children);
  return d;
}

export class PhoneShell {
  private readonly bar: HTMLElement;
  private readonly title: HTMLButtonElement;
  private readonly tabs: HTMLElement;
  private readonly undo: HTMLButtonElement;
  private readonly full: HTMLButtonElement;
  private readonly runButton: HTMLButtonElement;
  private readonly percent: HTMLButtonElement;
  private readonly selectionBar = box('ph-selection');
  private readonly notice = box('ph-notice');
  private readonly hint = box('ph-hint');
  private readonly lastLine = document.createElement('span');
  private sheet: HTMLElement | null = null;
  private noticeTimer = 0;
  private selectionKey = '';

  constructor(private readonly deps: PhoneShellDeps) {
    this.title = button('phTitle', 'Name and settings of the flowgraph', '', () => deps.openTitle());
    this.tabs = box('ph-tabs');
    this.tabs.setAttribute('role', 'tablist');
    for (const [tab, label] of [['editor', 'Flowgraph'], ['qtgui', 'Plots']]) {
      const b = button('phTab-' + tab, label, label, () => deps.activateTab(tab));
      b.setAttribute('role', 'tab');
      this.tabs.append(b);
    }
    this.undo = button('phUndo', 'Undo', icon('undo'), () => deps.undo());
    this.full = button('phFull', 'Full screen', icon('fill'), () => this.setFull(true));
    this.runButton = button('phRun', 'Run', '', () => { this.notice.classList.remove('shown'); return deps.running() ? deps.stop() : deps.run(); });
    this.bar = box('ph-bar',
      button('phBack', 'Back', icon('back'), () => this.leave()),
      this.title, this.tabs, this.undo, this.full, this.runButton,
      button('phMore', 'Menu', icon('more'), () => this.openMenu()));
    document.querySelector('header')!.append(this.bar);

    this.percent = button('phPercent', 'Show the whole flowgraph', '', () => deps.zoomToFit());
    const canvas = byId('canvasWrap');
    canvas.append(
      box('ph-zoom',
        button('phZoomOut', 'Zoom out', icon('minus', 20), () => deps.zoomBy(1 / 1.3)),
        this.percent,
        button('phZoomIn', 'Zoom in', icon('add', 20), () => deps.zoomBy(1.3))),
      this.hint);
    if (!deps.embedded) {
      canvas.append(button('phAdd', 'Add a block', icon('add', 26), () => deps.openPalette()));
      byId('editorPane').append(this.selectionBar);
    }
    byId('workspaceContent').append(button('phFullEnd', 'Leave full screen', icon('shrink'), () => this.setFull(false)));
    this.lastLine.id = 'phLastLine';
    byId('consoleToggleCaret').before(this.lastLine);
    document.body.append(this.notice);
    this.hint.setAttribute('role', 'status');

    deps.narrow.addEventListener('change', () => this.followWidth());
    document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) this.showFull(false); });
    // Android's Back button. True: something on this page was closed, stay here.
    (window as any).__grBack = () => this.back();
    this.followWidth();
  }

  get active(): boolean { return this.deps.narrow.matches; }

  private followWidth(): void {
    document.documentElement.classList.toggle('phone', this.active);
    if (!this.active) this.closeSheet();
    this.update();
  }

  /** Brings everything up to date; cheap enough to call after every drawing. */
  update(): void {
    const { deps } = this, running = deps.running(), tab = deps.activeTab();
    const root = document.documentElement;
    root.classList.toggle('ph-running', running);
    root.classList.toggle('ph-tabbed', running || tab === 'qtgui');
    root.classList.toggle('ph-embed', deps.embedded);
    root.classList.toggle('ph-plots', tab === 'qtgui');
    root.classList.toggle('ph-recordings', deps.hasRecordingTabs());
    root.dataset.phText = tab === 'qtgui' ? deps.printsText() : 'no';
    this.title.textContent = deps.title();
    for (const b of this.tabs.children) {
      const on = b.id === 'phTab-' + tab;
      b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on));
    }
    this.undo.disabled = !deps.canUndo();
    this.runButton.textContent = running ? '■ Stop' : '▶ Run';
    this.runButton.classList.toggle('running', running);
    this.runButton.disabled = !running && !deps.canRun();
    this.runButton.setAttribute('aria-label', running ? 'Stop' : 'Run');
    this.showZoom(deps.zoom());
    if (!running && root.classList.contains('ph-full')) this.setFull(false);
    this.showSelection();
  }

  showZoom(zoom: number): void { this.percent.textContent = `${Math.round(zoom * 100)}%`; }

  private showSelection(): void {
    const info = this.active && !this.deps.embedded ? this.deps.selection() : null;
    document.documentElement.classList.toggle('ph-selected', !!info);
    const key = JSON.stringify(info);   // the actions' functions are always looked up fresh, see below
    if (key === this.selectionKey) return;
    this.selectionKey = key;
    this.selectionBar.replaceChildren();
    if (!info) return;
    this.selectionBar.append(box('ph-selection-title', info.title));
    const row = box('ph-selection-row');
    info.actions.forEach((action, index) => row.append(this.actionButton(action, () => this.deps.selection()?.actions[index].run())));
    if (info.more?.length) row.append(this.actionButton({ label: 'More', icon: 'more', run() {} }, () => this.openSelectionSheet()));
    this.selectionBar.append(row);
  }

  private actionButton(action: Action, onTap: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ph-action' + (action.danger ? ' danger' : '');
    b.innerHTML = action.icon ? icon(action.icon) : '';
    b.append(Object.assign(document.createElement('span'), { textContent: action.label }));
    b.disabled = action.enabled === false;
    b.addEventListener('click', onTap);
    return b;
  }

  // ---- sheets from the bottom ----
  openSheet(title: string, content: (Node | string)[]): void {
    this.closeSheet();
    this.notice.classList.remove('shown');
    const head = box('ph-sheet-head', box('ph-sheet-title', title),
      button('phSheetClose', 'Close', icon('close'), () => this.closeSheet()));
    const panel = box('ph-sheet-panel', head, box('ph-sheet-body', ...content));
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', title);
    const sheet = this.sheet = box('ph-sheet', panel);
    sheet.addEventListener('click', event => { if (event.target === sheet) this.closeSheet(); });
    this.pullToClose(head, panel);
    document.body.append(sheet);
  }

  closeSheet(): void { this.sheet?.remove(); this.sheet = null; }

  private pullToClose(head: HTMLElement, panel: HTMLElement): void {
    let from = 0, by = 0;
    head.addEventListener('touchstart', e => { from = e.touches[0].clientY; by = 0; }, { passive: true });
    head.addEventListener('touchmove', e => {
      by = Math.max(0, e.touches[0].clientY - from);
      panel.style.transform = `translateY(${by}px)`;
    }, { passive: true });
    head.addEventListener('touchend', () => { if (by > 70) this.closeSheet(); else panel.style.transform = ''; });
  }

  private row(action: Action & { checked?: boolean }): HTMLElement {
    const off = action.enabled === false || !!action.reason;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ph-row' + (action.danger ? ' danger' : '') + (off ? ' off' : '');
    b.innerHTML = `<span class="ph-row-icon">${action.checked ? icon('check', 20) : action.icon ? icon(action.icon, 20) : ''}</span>`;
    b.append(Object.assign(document.createElement('span'), { textContent: action.label }));
    if (action.checked !== undefined) b.setAttribute('aria-pressed', String(action.checked));
    if (off) b.setAttribute('aria-disabled', 'true');
    b.addEventListener('click', () => {
      if (off) { if (action.reason) this.say(action.reason); return; }
      this.closeSheet();
      action.run();
    });
    return b;
  }

  openActions(title: string, actions: Action[]): void { this.openSheet(title, actions.map(a => this.row(a))); }

  openSelectionSheet(): void {
    const info = this.deps.selection();
    if (info) this.openActions(info.title, [...info.actions, ...info.more ?? []]);
  }

  openMenu(): void {
    const quick = box('ph-quick');
    for (const action of this.deps.quick())
      quick.append(this.actionButton(action, () => { this.closeSheet(); action.run(); }));
    const menus = this.deps.menus().map(menu => {
      const details = document.createElement('details');
      details.name = 'ph-menu';   // opening one closes the others
      const summary = document.createElement('summary');
      summary.innerHTML = `<span>${menu.label}</span>${icon('chevron', 20)}`;
      details.append(summary, ...menu.items.filter((i): i is MenuItem => i !== 'sep').map(item => this.row({
        label: item.label, run: () => item.run?.(), danger: item.danger, reason: item.reason,
        enabled: item.enabled?.(), checked: item.check?.(),
      })));
      return details;
    });
    this.openSheet('Menu', [quick, ...menus]);
  }

  // ---- words on the screen ----
  say(text: string, ms = 5000, bad = false): void {
    if (!this.active) return;
    this.notice.classList.toggle('bad', bad);
    this.notice.textContent = text;
    this.notice.classList.add('shown');
    clearTimeout(this.noticeTimer);
    this.noticeTimer = window.setTimeout(() => this.notice.classList.remove('shown'), ms);
  }

  onLog(lines: string[]): void {
    const line = lines.filter(l => l.trim()).pop();
    if (line) this.lastLine.textContent = line.trim().slice(0, 200);
    const serious = lines.find(l => /^(cannot|could not|nothing to|error|cancelled|training:|".*" is unavailable)/i.test(l.trim()));
    // Has to be seen although the console is folded.
    if (serious && !this.consoleShown()) this.say(serious.trim(), 7000, true);
  }

  /** Plots cover the console, except for a flowgraph that prints its results. */
  private consoleShown(): boolean {
    return this.deps.activeTab() === 'qtgui' ? document.documentElement.dataset.phText !== 'no' : this.deps.consoleOpen();
  }

  /** Stays until it is called with null, or until the cross is tapped. */
  tell(text: string | null, onClose?: () => void): void {
    this.hint.replaceChildren();
    this.hint.classList.toggle('shown', text !== null);
    if (text === null) return;
    this.hint.append(text);
    if (onClose) this.hint.append(button('phHintClose', 'Cancel', icon('close', 18), onClose));
  }

  // ---- full screen ----
  setFull(on: boolean): void {
    if (native()?.fullScreen) native()!.fullScreen!(on);
    else if (on) void document.documentElement.requestFullscreen?.().catch(() => {});
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    this.showFull(on);
  }

  private showFull(on: boolean): void { document.documentElement.classList.toggle('ph-full', on); }

  // ---- back ----
  private leave(): void {
    if (this.back()) return;
    if (native()?.leave) native()!.leave!();
    else location.href = '/app/start.html';
  }

  back(): boolean {
    const root = document.documentElement;
    if (this.sheet) { this.closeSheet(); return true; }
    if (this.deps.escape()) return true;
    if (root.classList.contains('ph-full') || document.fullscreenElement) { this.setFull(false); return true; }
    if (!this.active || this.deps.embedded) return false;
    if (this.deps.paletteOpen()) { this.deps.closePalette(); return true; }
    if (this.deps.activeTab() !== 'editor') { this.deps.activateTab('editor'); return true; }
    if (this.deps.consoleOpen()) { this.deps.toggleConsole(); return true; }
    return false;
  }
}
