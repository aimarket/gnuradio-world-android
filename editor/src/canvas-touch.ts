// Fingers on the flowgraph. Upstream's canvas is made for a mouse: a finger on
// a block dragged it, two fingers did nothing, and ports were 17 px high.
//
//   one finger    pans, wherever it starts; on a selected block it moves it
//   tap           selects a block or a wire, starts or ends a wire on a port
//   double tap    a block: its properties. Empty canvas: zoom in, or to fit
//   hold          a block: picks it up, and without moving opens its menu
//   two fingers   zoom and pan together, around the point between them
//
// Every touch is caught before the mouse handlers of the blocks see it. The
// browser's own panning is off (touch-action), because it would swallow the
// second finger of a pinch that began as a pan.
import { boundsBetween, boundsIntersect, type Point } from './selection';
import type { Conn, Inst } from './graph-model';
import type { EditorGraphState } from './editor-state';
import type { CanvasConnectionController, PortKind } from './canvas-connections';
import type { CanvasGestureController } from './canvas-gestures';

export interface PortHit { inst: Inst; kind: PortKind; index: number }
interface Rect { x: number; y: number; w: number; h: number }

export interface CanvasTouchDeps {
  state: EditorGraphState;
  svg: SVGSVGElement;
  wrap: HTMLElement;
  scroller: HTMLElement;
  selectionLayer: HTMLElement;
  gridSize: number;
  connections: CanvasConnectionController;
  gestures: CanvasGestureController;
  zoom(): number;
  zoomLimits(): { min: number; max: number };
  /** Draws at a new zoom, without a line in the console. */
  setZoom(zoom: number): void;
  zoomToFit(): void;
  /** Canvas size in px at a zoom, never smaller than the pane. */
  extent(zoom: number): { width: number; height: number };
  blockHidden(inst: Inst): boolean;
  geom(inst: Inst): { w: number; h: number };
  ports(inst: Inst): (PortHit & { rect: Rect })[];
  render(): void;
  select(uid: string | null, additive?: boolean): void;
  selectConnection(conn: Conn): void;
  showProperties(inst: Inst): void;
  showBlockMenu(inst: Inst, at: Point): void;
  showWireMenu(conn: Conn, at: Point): void;
  showCanvasMenu(point: Point): void;
  closeMenus(): void;
  /** A tap has selected this block. */
  tapped(inst: Inst): void;
  /** Selecting several: a tap adds, a finger on empty canvas draws a box. */
  selecting(): boolean;
}

type Target =
  | { on: 'port'; port: PortHit }
  | { on: 'block'; inst: Inst }
  | { on: 'wire'; conn: Conn; port: PortHit | null }
  | { on: 'canvas' };

const SLOP = 8;            // px a finger may wobble and still be a tap
const HOLD_MS = 420;
const DOUBLE_TAP_MS = 320;
const EDGE = 40;           // px from the pane's edge where dragging scrolls it
const PORT_REACH = 24;     // px around a port that still count as the port

type Mode = 'undecided' | 'held' | 'pan' | 'block' | 'wire' | 'box' | 'done';

export class CanvasTouchController {
  private readonly fingers = new Map<number, Point>();
  private mode: Mode = 'done';
  private target: Target = { on: 'canvas' };
  private down: Point = { x: 0, y: 0 };
  private last: Point = { x: 0, y: 0 };
  private holdTimer = 0;
  private lastTap: { time: number; at: Point; uid: string | null } | null = null;
  private speed = { x: 0, y: 0, time: 0 };
  private frame = 0;       // inertia or edge scrolling
  private box: { rect: SVGRectElement; start: Point; before: Set<string> } | null = null;
  private pinch: { distance: number; zoom: number; content: Point; left: number; top: number;
                   next: { zoom: number; left: number; top: number }; spacer: HTMLElement; frame: number } | null = null;
  private touchedAt = 0;

  constructor(private readonly deps: CanvasTouchDeps) {
    const { svg, scroller } = deps;
    scroller.style.touchAction = 'none';
    // Without this the browser adds a click and a long press of its own, which
    // land on whatever has just opened under the finger.
    scroller.addEventListener('touchstart', event => { if (event.cancelable) event.preventDefault(); }, { passive: false });
    scroller.addEventListener('pointerdown', this.onDown, true);
    scroller.addEventListener('pointermove', this.onMove, true);
    scroller.addEventListener('pointerup', this.onUp, true);
    scroller.addEventListener('pointercancel', this.onUp, true);
    // The browser's own long press; ours has already decided what it means.
    svg.addEventListener('contextmenu', event => {
      if (performance.now() - this.touchedAt > 1500) return;
      event.preventDefault(); event.stopPropagation();
    }, true);
  }

  /** Zooms around a point of the pane, by default its middle. */
  zoomBy(factor: number, at?: Point): void {
    const { scroller } = this.deps;
    const x = at?.x ?? scroller.clientWidth / 2, y = at?.y ?? scroller.clientHeight / 2;
    const before = this.deps.zoom(), zoom = this.clampZoom(before * factor);
    const content = { x: (scroller.scrollLeft + x) / before, y: (scroller.scrollTop + y) / before };
    this.deps.setZoom(zoom);
    scroller.scrollTo(content.x * zoom - x, content.y * zoom - y);
  }

  private readonly onDown = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch') return;
    event.stopPropagation();
    this.touchedAt = performance.now();
    this.deps.closeMenus();
    (document.activeElement as HTMLElement | null)?.blur?.();
    this.deps.scroller.setPointerCapture(event.pointerId);
    this.stopFrame();
    const at = { x: event.clientX, y: event.clientY };
    if (event.isPrimary) { this.fingers.clear(); this.endPinch(); }
    this.fingers.set(event.pointerId, at);
    if (this.fingers.size === 2) { this.abandon(); this.beginPinch(); return; }
    if (this.fingers.size > 2) return;
    this.down = this.last = at;
    this.speed = { x: 0, y: 0, time: performance.now() };
    this.target = this.hit(at);
    this.mode = 'undecided';
    clearTimeout(this.holdTimer);
    this.holdTimer = window.setTimeout(this.onHold, HOLD_MS);
  };

  private readonly onHold = (): void => {
    if (this.mode !== 'undecided' || this.target.on === 'port') return;
    navigator.vibrate?.(12);
    if (this.target.on === 'block') {
      this.mode = 'held';
      if (!this.deps.state.selectedBlocks.has(this.target.inst.uid))
        this.deps.select(this.target.inst.uid, this.deps.selecting());
      return;
    }
    this.mode = 'done';
    if (this.target.on === 'canvas') this.deps.showCanvasMenu(this.toCanvas(this.down));
    else { this.deps.selectConnection(this.target.conn); this.deps.showWireMenu(this.target.conn, this.down); }
  };

  private readonly onMove = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch' || !this.fingers.has(event.pointerId)) return;
    event.stopPropagation();
    this.touchedAt = performance.now();
    const at = { x: event.clientX, y: event.clientY };
    this.fingers.set(event.pointerId, at);
    if (this.pinch) { this.movePinch(); return; }
    if (this.mode === 'done') return;
    if (this.mode === 'undecided' || this.mode === 'held') {
      if (Math.hypot(at.x - this.down.x, at.y - this.down.y) < SLOP) return;
      clearTimeout(this.holdTimer);
      this.begin();
    }
    const now = performance.now(), dt = Math.max(1, now - this.speed.time);
    const dx = at.x - this.last.x, dy = at.y - this.last.y;
    if (dt > 4) this.speed = { x: 0.7 * dx / dt + 0.3 * this.speed.x, y: 0.7 * dy / dt + 0.3 * this.speed.y, time: now };
    this.last = at;
    if (this.mode === 'pan') { this.deps.scroller.scrollBy(-dx, -dy); return; }
    this.follow();
    if (!this.frame && this.edgeSpeed().some(Boolean)) this.frame = requestAnimationFrame(this.scrollAtEdge);
  };

  /** The finger has moved far enough to mean something. */
  private begin(): void {
    const { target } = this, { state } = this.deps, held = this.mode === 'held';
    const from = this.toCanvas(this.down), port = 'port' in target ? target.port : null;
    if (port) {
      this.mode = 'wire';
      const waiting = this.deps.connections.origin;
      // A second wire end is being dragged to: leave the first one alone.
      if (!waiting) this.deps.connections.begin(port.inst, port.kind, port.index, from);
    } else if (target.on === 'block' && (held || state.selectedBlocks.has(target.inst.uid))) {
      this.mode = 'block';
      this.deps.gestures.beginDrag(target.inst, from);
    } else if (this.deps.selecting()) {
      this.mode = 'box';
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('class', 'selection-box');
      this.deps.selectionLayer.appendChild(rect);
      this.box = { rect, start: from, before: new Set(state.selectedBlocks) };
    } else this.mode = 'pan';
  }

  private follow(): void {
    const point = this.toCanvas(this.last);
    if (this.mode === 'block') this.deps.gestures.dragTo(point);
    else if (this.mode === 'wire') {
      const goal = this.goal(this.last);
      this.deps.connections.updatePreview(goal ? centre(goal) : point);
    } else if (this.mode === 'box') this.drawBox(point);
  }

  private readonly onUp = (event: PointerEvent): void => {
    if (event.pointerType !== 'touch' || !this.fingers.delete(event.pointerId)) return;
    event.stopPropagation();
    this.touchedAt = performance.now();
    if (this.pinch) {
      if (this.fingers.size >= 2) return;
      this.endPinch();
      // The finger that stays goes on panning, from where it is now.
      const [rest] = this.fingers.values();
      if (rest) { this.last = this.down = rest; this.speed = { x: 0, y: 0, time: performance.now() }; this.mode = 'pan'; }
      return;
    }
    if (this.fingers.size) return;
    clearTimeout(this.holdTimer);
    this.stopFrame();
    const mode = this.mode, cancelled = event.type === 'pointercancel';
    this.mode = 'done';
    if (mode === 'undecided') { if (!cancelled) this.tap(); return; }
    if (mode === 'held') { if (!cancelled && this.target.on === 'block') this.deps.showBlockMenu(this.target.inst, this.last); return; }
    if (mode === 'pan') { if (!cancelled && performance.now() - this.speed.time < 60) this.glide(); return; }
    if (mode === 'block') { this.deps.gestures.endDrag(!cancelled); return; }
    if (mode === 'box') { this.box?.rect.remove(); this.box = null; return; }
    if (mode === 'wire') {
      const goal = cancelled ? null : this.goal(this.last);
      if (goal) this.deps.connections.finishAt(goal.inst, goal.kind, goal.index);
      else { this.deps.connections.cancel(); this.deps.render(); }
    }
  };

  private tap(): void {
    const { target } = this, { state, connections } = this.deps;
    const uid = target.on === 'block' ? target.inst.uid : null;
    const now = performance.now(), before = this.lastTap;
    const twice = !!before && now - before.time < DOUBLE_TAP_MS && before.uid === uid &&
      Math.hypot(this.down.x - before.at.x, this.down.y - before.at.y) < 30;
    this.lastTap = twice ? null : { time: now, at: this.down, uid };

    if (connections.origin) {
      const goal = this.goal(this.down);
      if (goal) { connections.finishAt(goal.inst, goal.kind, goal.index); return; }
      const same = target.on === 'port' && connections.origin.uid === target.port.inst.uid &&
        connections.origin.kind === target.port.kind && connections.origin.port === target.port.index;
      connections.cancel();
      if (same || target.on !== 'port') { this.deps.render(); return; }
    }
    if (target.on === 'port') {
      connections.begin(target.port.inst, target.port.kind, target.port.index, this.toCanvas(this.down));
      navigator.vibrate?.(8);
      this.deps.render();
      return;
    }
    if (target.on === 'wire') { this.deps.selectConnection(target.conn); return; }
    if (target.on === 'block') {
      if (twice && !this.deps.selecting()) { this.deps.select(target.inst.uid); this.deps.showProperties(target.inst); return; }
      if (!this.deps.selecting() && state.selectedBlocks.size > 1) this.deps.select(null);
      this.deps.select(target.inst.uid, this.deps.selecting());
      this.deps.tapped(target.inst);
      return;
    }
    if (twice) {
      const pane = this.deps.scroller.getBoundingClientRect();
      if (this.deps.zoom() < 0.85) this.zoomBy(1 / this.deps.zoom(), { x: this.down.x - pane.left, y: this.down.y - pane.top });
      else this.deps.zoomToFit();
      return;
    }
    if (!this.deps.selecting() && (state.selectedBlocks.size || state.selectedConnection)) this.deps.select(null);
  }

  // ---- what is under the finger ----
  private toCanvas(point: Point): Point {
    const rect = this.deps.svg.getBoundingClientRect(), zoom = this.deps.zoom();
    return { x: (point.x - rect.left) / zoom, y: (point.y - rect.top) / zoom };
  }

  private *shownBlocks(): Generator<Inst> {
    const { insts } = this.deps.state;
    for (let i = insts.length - 1; i >= 0; i--) if (!this.deps.blockHidden(insts[i])) yield insts[i];
  }

  private nearestPort(at: Point, reach: number, fits: (port: PortHit) => boolean): (PortHit & { rect: Rect; away: number }) | null {
    const p = this.toCanvas(at), zoom = this.deps.zoom();
    let best: (PortHit & { rect: Rect; away: number }) | null = null;
    for (const inst of this.shownBlocks()) for (const port of this.deps.ports(inst)) {
      if (!fits(port)) continue;
      const away = distance(p, port.rect) * zoom;
      if (away <= reach && (!best || away < best.away)) best = { ...port, away };
    }
    return best;
  }

  /** The port a wire can end on, near this place. */
  private goal(at: Point) {
    const from = this.deps.connections.origin;
    return from && this.nearestPort(at, 34, port => port.kind !== from.kind && port.inst.uid !== from.uid);
  }

  private hit(at: Point): Target {
    const p = this.toCanvas(at), zoom = this.deps.zoom();
    let block: Inst | null = null, inside = 0;
    for (const inst of this.shownBlocks()) {
      const { w, h } = this.deps.geom(inst);
      const depth = Math.min(p.x - inst.x, inst.x + w - p.x, p.y - inst.y, inst.y + h - p.y);
      if (depth >= 0) { block = inst; inside = depth * zoom; break; }
    }
    // Far zoomed out everything is near a port: then only a direct hit counts.
    const port = this.nearestPort(at, Math.min(PORT_REACH, 44 * zoom), () => true);
    if (port && (port.away === 0 || (block && inside < 6))) return { on: 'port', port };
    if (block) return { on: 'block', inst: block };
    // Between two ports that are close together lies a short wire: the nearer one is meant.
    const conn = this.nearestWire(at, port ? Math.min(14, port.away) : 14);
    if (conn) return { on: 'wire', conn, port };
    return port ? { on: 'port', port } : { on: 'canvas' };
  }

  private nearestWire(at: Point, reach: number): Conn | null {
    for (let away = 0; away <= reach; away += 3.5) for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
      const wire = document.elementsFromPoint(at.x + dx * away, at.y + dy * away)
        .map(e => e.closest<SVGGElement>('[data-conn]')).find(Boolean);
      if (wire) return this.deps.state.conns[Number(wire.dataset.conn)] ?? null;
    }
    return null;
  }

  // ---- box around several blocks ----
  private drawBox(point: Point): void {
    if (!this.box) return;
    const { state } = this.deps, area = boundsBetween(this.box.start, point);
    for (const key of ['x', 'y', 'width', 'height'] as const) this.box.rect.setAttribute(key, String(area[key]));
    const next = new Set(this.box.before);
    for (const inst of this.shownBlocks()) {
      const { w, h } = this.deps.geom(inst);
      if (boundsIntersect(area, { x: inst.x, y: inst.y, width: w, height: h })) next.add(inst.uid);
    }
    if (next.size === state.selectedBlocks.size && [...next].every(uid => state.selectedBlocks.has(uid))) return;
    state.selectedBlocks = next;
    state.selected = [...next].pop() ?? null;
    state.selectedConnection = null;
    this.deps.render();
  }

  // ---- two fingers ----
  private clampZoom(zoom: number): number {
    const { min, max } = this.deps.zoomLimits();
    return Math.max(min, Math.min(max, zoom));
  }

  private twoFingers(): { distance: number; middle: Point } {
    const [a, b] = [...this.fingers.values()], pane = this.deps.scroller.getBoundingClientRect();
    return { distance: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)),
      middle: { x: (a.x + b.x) / 2 - pane.left, y: (a.y + b.y) / 2 - pane.top } };
  }

  private beginPinch(): void {
    const { scroller } = this.deps, zoom = this.deps.zoom(), { distance, middle } = this.twoFingers();
    const left = scroller.scrollLeft, top = scroller.scrollTop;
    // Shrinking the drawing would shorten the scroll range and make it jump.
    const spacer = document.createElement('div');
    spacer.style.cssText = `position:absolute;width:1px;height:1px;left:${left + scroller.clientWidth - 1}px;top:${top + scroller.clientHeight - 1}px`;
    scroller.appendChild(spacer);
    this.pinch = { distance, zoom, left, top, spacer, frame: 0, next: { zoom, left, top },
      content: { x: (left + middle.x) / zoom, y: (top + middle.y) / zoom } };
    this.deps.svg.style.transformOrigin = '0 0';
    this.deps.svg.style.willChange = 'transform';
  }

  private movePinch(): void {
    const pinch = this.pinch!, { distance, middle } = this.twoFingers(), { scroller } = this.deps;
    const zoom = this.clampZoom(pinch.zoom * distance / pinch.distance), size = this.deps.extent(zoom);
    pinch.next = { zoom,
      left: clamp(pinch.content.x * zoom - middle.x, size.width - scroller.clientWidth),
      top: clamp(pinch.content.y * zoom - middle.y, size.height - scroller.clientHeight) };
    if (!pinch.frame) pinch.frame = requestAnimationFrame(() => { pinch.frame = 0; if (this.pinch === pinch) this.showPinch(); });
  }

  /** While the fingers move only the finished picture is scaled: drawing every block again takes too long. */
  private showPinch(): void {
    const { next, zoom, left, top } = this.pinch!, { svg, wrap } = this.deps;
    svg.style.transform = `translate(${left - next.left}px,${top - next.top}px) scale(${next.zoom / zoom})`;
    wrap.style.setProperty('--grid-size', `${this.deps.gridSize * next.zoom}px`);
    this.onZoom?.(next.zoom);
  }

  /** Told about every step of a pinch, for the number on the screen. */
  onZoom: ((zoom: number) => void) | null = null;

  private endPinch(): void {
    const pinch = this.pinch;
    if (!pinch) return;
    this.pinch = null;
    cancelAnimationFrame(pinch.frame);
    const { svg, scroller } = this.deps;
    this.deps.setZoom(pinch.next.zoom);
    svg.style.transform = svg.style.willChange = '';
    pinch.spacer.remove();
    scroller.scrollTo(pinch.next.left, pinch.next.top);
  }

  /** A second finger came down: whatever the first one was doing ends here. */
  private abandon(): void {
    clearTimeout(this.holdTimer);
    if (this.mode === 'block') this.deps.gestures.endDrag(true);
    if (this.mode === 'wire') { this.deps.connections.cancel(); this.deps.render(); }
    this.box?.rect.remove(); this.box = null;
    this.mode = 'done';
    this.lastTap = null;
  }

  // ---- movement without a finger ----
  private stopFrame(): void { cancelAnimationFrame(this.frame); this.frame = 0; }

  private glide(): void {
    let { x, y } = this.speed, before = performance.now();
    const step = (now: number) => {
      const dt = Math.min(40, now - before); before = now;
      this.deps.scroller.scrollBy(-x * dt, -y * dt);
      const slower = Math.exp(-dt / 325);
      x *= slower; y *= slower;
      this.frame = Math.hypot(x, y) > 0.03 ? requestAnimationFrame(step) : 0;
    };
    if (Math.hypot(x, y) > 0.15) this.frame = requestAnimationFrame(step);
  }

  private edgeSpeed(): [number, number] {
    const pane = this.deps.scroller.getBoundingClientRect();
    const speed = (at: number, low: number, high: number) => (at < low + EDGE ? at - low - EDGE : at > high - EDGE ? at - high + EDGE : 0) / 4;
    return [speed(this.last.x, pane.left, pane.right), speed(this.last.y, pane.top, pane.bottom)].map(v => Math.max(-14, Math.min(14, v))) as [number, number];
  }

  private readonly scrollAtEdge = (): void => {
    this.frame = 0;
    const [x, y] = this.edgeSpeed();
    if (!x && !y || !['block', 'wire', 'box'].includes(this.mode)) return;
    this.deps.scroller.scrollBy(x, y);
    this.follow();
    this.frame = requestAnimationFrame(this.scrollAtEdge);
  };
}

const clamp = (value: number, max: number) => Math.max(0, Math.min(Math.max(0, max), value));
const centre = ({ rect }: { rect: Rect }): Point => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
const distance = (p: Point, r: Rect) =>
  Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h));
