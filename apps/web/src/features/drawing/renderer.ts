/** Interactive 2D view of a drawing on a canvas. Knows nothing about React. */
import type { Entity, EntityOf, Extents, Point } from "@planform/shared";
import { CANVAS_COLOR, readableColor } from "./colors";
import { LINE_SPACING, mergeExtents, textBox, textLines } from "./geometry";
import { tracePath } from "./paths";
import type { Scene } from "./scene";
import { type Viewport, fit, panBy, toDrawing, toScreen, zoomAt } from "./viewport";

const ACCENT = "#5fb0ea";
const MARKER = "#f0b03f";
const FIT_MARGIN = 40;
const PICK_PIXELS = 6;
const CLICK_PIXELS = 4;
/** Smaller text is unreadable, so only a faint block is drawn in its place, or nothing at all. */
const MIN_TEXT_PIXELS = 3.5;
const MIN_BLOCK_PIXELS = 0.8;
const FONT = '"IBM Plex Sans Condensed", sans-serif';
/** Cap height of IBM Plex Sans Condensed relative to its font size. CAD text height is cap height. */
const CAP_HEIGHT = 0.698;
/** When drawing takes longer than this, gestures move the last image and redraw when they pause. */
const SLOW_FRAME_MS = 40;
const SETTLE_MS = 90;
/** Large drawings are split into a grid so that parts outside the view can be skipped. */
const TILE_THRESHOLD = 4000;
const TILES = 12;

interface Batch {
  layer: string;
  color: string;
  kind: "stroke" | "fill" | "tint" | "pale";
  /** Width in drawing units; 0 draws a hairline. */
  width: number;
  path: Path2D;
  extents: Extents;
}

const ALPHA = { stroke: 1, fill: 1, tint: 0.45, pale: 0.12 } as const;

export interface RendererState {
  view: Viewport;
  /** Drawing coordinates under the pointer. */
  cursor: Point | null;
}

/** Where the pointer is, in drawing coordinates. */
export interface Pointer {
  point: Point;
  /** Drawing units per pixel. */
  pixel: number;
  shift: boolean;
  alt: boolean;
}

/** What an overlay needs for drawing on top of the plan. */
export interface Frame {
  context: CanvasRenderingContext2D;
  view: Viewport;
  /** Subtracted from the coordinates of paths, which keeps them exact far away from zero. */
  origin: Point;
  /** Draws in drawing coordinates, y up. Lengths, line widths included, are in drawing units. */
  inDrawing: (draw: () => void) => void;
  toScreen: (point: Point) => Point;
}

/** Something drawn over the drawing that also takes over clicks. */
export interface CanvasOverlay {
  draw(frame: Frame): void;
  /** Returns whether a drag starts here. Otherwise dragging moves the view. */
  down(pointer: Pointer): boolean;
  drag(pointer: Pointer): void;
  /** The end of a drag. `keep` is false when it was interrupted. */
  drop(keep: boolean): void;
  click(pointer: Pointer): void;
  /** Null when the pointer leaves the canvas. */
  hover(pointer: Pointer | null): void;
  cursor(): string;
}

export class DrawingRenderer {
  private readonly context: CanvasRenderingContext2D;
  private readonly base = document.createElement("canvas");
  private readonly baseContext: CanvasRenderingContext2D;
  private readonly origin: Point;
  private readonly batches: Batch[];
  private readonly texts: { entity: EntityOf<"text">; color: string; extents: Extents }[] = [];
  private readonly wrapped = new Map<string, string[]>();
  private readonly points: { entity: EntityOf<"point">; color: string }[] = [];
  private readonly layerColors: Map<string, string>;
  private readonly controller = new AbortController();
  private readonly resizeObserver: ResizeObserver;
  private readonly listeners = new Set<() => void>();
  private readonly pointers = new Map<number, Point>();

  private state: RendererState;
  private baseView: Viewport | null = null;
  private baseDuration = 0;
  private limits = { min: 0, max: Infinity };
  private hiddenLayers: ReadonlySet<string> = new Set();
  private selected: Entity[] = [];
  private hovered: Entity[] = [];
  private hoveredId: string | null = null;
  private markers: { points: readonly Point[]; active: number } = { points: [], active: -1 };
  private frame = 0;
  private settleTimer = 0;
  private dragged = 0;
  private fitted = false;
  private overlay: CanvasOverlay | null = null;
  /** How strongly the drawing shows below an overlay. */
  private strength = 1;
  private omitted: ReadonlySet<string> = new Set();
  /** The overlay handles the current drag. */
  private captured = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly scene: Scene,
    private readonly onSelect: (id: string | null) => void,
  ) {
    this.context = canvas.getContext("2d")!;
    this.baseContext = this.base.getContext("2d", { alpha: false })!;
    const { min, max } = scene.extents;
    this.origin = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2];
    this.layerColors = new Map(scene.ir.layers.map(({ name, color }) => [name, color]));
    this.batches = this.buildBatches();
    this.state = {
      view: { center: this.origin, scale: 1, width: 0, height: 0 },
      cursor: null,
    };
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.listen();
    // Text drawn before the font arrives would keep the fallback font until the next redraw.
    void document.fonts.load("16px 'IBM Plex Sans Condensed'").then(() => {
      this.wrapped.clear();
      this.invalidate();
    });
  }

  destroy(): void {
    this.controller.abort();
    this.resizeObserver.disconnect();
    this.listeners.clear();
    cancelAnimationFrame(this.frame);
    clearTimeout(this.settleTimer);
  }

  // --- State for the surrounding interface ---

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  readonly getState = () => this.state;

  private update(change: Partial<RendererState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  // --- Commands ---

  setHiddenLayers(layers: ReadonlySet<string>): void {
    this.hiddenLayers = layers;
    this.invalidate();
  }

  setSelection(id: string | null): void {
    this.selected = id ? this.scene.leaves(id) : [];
    this.requestFrame();
  }

  setMarkers(points: readonly Point[], active = -1): void {
    this.markers = { points, active };
    this.requestFrame();
  }

  /** Lets `overlay` draw on top of the drawing and handle the pointer. */
  setOverlay(overlay: CanvasOverlay | null): void {
    if (this.captured) this.overlay?.drop(false);
    this.captured = false;
    this.overlay = overlay;
    this.invalidate();
    this.setHovered(null);
    this.canvas.style.cursor = overlay?.cursor() ?? "";
    this.requestFrame();
  }

  /**
   * Sets how strongly the drawing shows below an overlay, from 0 to 1, and which of its texts are left
   * out because the overlay writes them itself.
   */
  setUnderlay(strength: number, omit: ReadonlySet<string>): void {
    this.strength = strength;
    this.omitted = omit;
    this.invalidate();
  }

  /** Draws the overlay again after its contents changed. */
  readonly refresh = () => {
    if (this.overlay) this.canvas.style.cursor = this.overlay.cursor();
    this.requestFrame();
  };

  /** The nearest end or corner of a line on a visible layer. */
  readonly corner = (point: Point, reach: number): Point | null =>
    this.scene.corner(point, reach, this.hiddenLayers);

  /** Shows all visible layers. */
  fit(): void {
    this.show(this.scene.visibleExtents(this.hiddenLayers) ?? this.scene.extents);
  }

  /** Shows `extents`, but never closer than `context` drawing units across. */
  show(extents: Extents, context = 0): void {
    const middle = [0, 1].map((axis) => (extents.min[axis]! + extents.max[axis]!) / 2);
    const [x = 0, y = 0] = middle;
    const surroundings: Extents = {
      min: [x - context / 2, y - context / 2],
      max: [x + context / 2, y + context / 2],
    };
    this.setView(
      fit(this.state.view, mergeExtents(extents, surroundings)!, FIT_MARGIN, this.limits.max / 100),
    );
  }

  zoom(factor: number, anchor?: Point): void {
    const { view } = this.state;
    this.setView(zoomAt(view, factor, anchor ?? [view.width / 2, view.height / 2], this.limits));
  }

  pan(dx: number, dy: number): void {
    this.setView(panBy(this.state.view, dx, dy));
  }

  // --- Input ---

  private listen(): void {
    const { canvas } = this;
    const options = { signal: this.controller.signal };
    const at = (event: MouseEvent): Point => {
      const box = canvas.getBoundingClientRect();
      return [event.clientX - box.left, event.clientY - box.top];
    };

    canvas.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        // Lines or pages instead of pixels, depending on browser and device.
        const pixels = event.deltaY * ([1, 16, 400][event.deltaMode] ?? 1);
        // Pinching a trackpad arrives as a wheel event with ctrlKey and much smaller steps.
        const speed = event.ctrlKey ? 0.01 : 0.0016;
        this.zoom(Math.exp(-Math.max(-300, Math.min(300, pixels)) * speed), at(event));
      },
      { ...options, passive: false },
    );

    canvas.addEventListener(
      "pointerdown",
      (event) => {
        if (event.button > 1) return;
        // Stops the browser's middle-button scrolling.
        if (event.button === 1) event.preventDefault();
        canvas.setPointerCapture(event.pointerId);
        if (this.pointers.size === 0) this.dragged = 0;
        this.pointers.set(event.pointerId, at(event));
        if (this.pointers.size > 1) this.release(false);
        else if (event.button === 0 && this.overlay) {
          this.captured = this.overlay.down(this.pointerAt(event, at(event)));
        }
      },
      options,
    );

    canvas.addEventListener(
      "pointermove",
      (event) => {
        const position = at(event);
        const previous = this.pointers.get(event.pointerId);
        if (previous) this.drag(event.pointerId, previous, position, event);
        else if (this.overlay) {
          this.overlay.hover(this.pointerAt(event, position));
          this.refresh();
        } else this.setHovered(this.pickAt(position));
        this.update({ cursor: toDrawing(this.state.view, position) });
      },
      options,
    );

    canvas.addEventListener(
      "pointerup",
      (event) => {
        const wasClick =
          this.pointers.delete(event.pointerId) &&
          this.pointers.size === 0 &&
          event.button === 0 &&
          this.dragged < CLICK_PIXELS;
        this.release(!wasClick);
        if (!wasClick) return;
        if (this.overlay) this.overlay.click(this.pointerAt(event, at(event)));
        else this.onSelect(this.pickAt(at(event))?.id ?? null);
      },
      options,
    );
    canvas.addEventListener(
      "pointercancel",
      (event) => {
        this.pointers.delete(event.pointerId);
        this.release(false);
      },
      options,
    );
    canvas.addEventListener(
      "pointerleave",
      () => {
        this.setHovered(null);
        this.overlay?.hover(null);
        this.refresh();
        this.update({ cursor: null });
      },
      options,
    );
  }

  private pointerAt(event: MouseEvent, position: Point): Pointer {
    const { view } = this.state;
    return {
      point: toDrawing(view, position),
      pixel: 1 / view.scale,
      shift: event.shiftKey,
      alt: event.altKey,
    };
  }

  /** Ends a drag of the overlay, if there is one. */
  private release(keep: boolean): void {
    if (!this.captured) return;
    this.captured = false;
    this.overlay?.drop(keep);
    this.refresh();
  }

  private drag(id: number, previous: Point, position: Point, event: MouseEvent): void {
    const other = [...this.pointers].find(([key]) => key !== id)?.[1];
    this.dragged += Math.hypot(position[0] - previous[0], position[1] - previous[1]);
    this.pointers.set(id, position);
    if (this.dragged < CLICK_PIXELS) return;
    if (this.captured) {
      this.overlay?.drag(this.pointerAt(event, position));
      this.refresh();
      return;
    }
    if (!other) {
      this.pan(position[0] - previous[0], position[1] - previous[1]);
      return;
    }
    // Two fingers: zoom around their midpoint and move with it.
    const before = Math.hypot(previous[0] - other[0], previous[1] - other[1]);
    const after = Math.hypot(position[0] - other[0], position[1] - other[1]);
    this.pan((position[0] - previous[0]) / 2, (position[1] - previous[1]) / 2);
    if (before > 0 && after > 0) {
      this.zoom(after / before, [(position[0] + other[0]) / 2, (position[1] + other[1]) / 2]);
    }
  }

  private pickAt(position: Point): Entity | null {
    const { view } = this.state;
    return this.scene.pick(toDrawing(view, position), PICK_PIXELS / view.scale, this.hiddenLayers);
  }

  private setHovered(entity: Entity | null): void {
    if ((entity?.id ?? null) === this.hoveredId) return;
    this.hoveredId = entity?.id ?? null;
    this.hovered = entity ? [entity] : [];
    this.requestFrame();
  }

  // --- Drawing ---

  private resize(): void {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    for (const canvas of [this.canvas, this.base]) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    this.baseView = null;
    this.update({ view: { ...this.state.view, width, height } });
    if (!this.fitted) {
      this.fitted = true;
      const whole = fit(this.state.view, this.scene.extents, FIT_MARGIN).scale;
      this.limits = { min: whole / 50, max: whole * 100_000 };
      this.fit();
    }
    // Resizing clears the canvas, so it is redrawn before the browser paints to avoid a flash.
    this.draw();
  }

  private setView(view: Viewport): void {
    this.update({ view });
    this.requestFrame();
  }

  private invalidate(): void {
    this.baseView = null;
    this.requestFrame();
  }

  private requestFrame(): void {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private draw(): void {
    const { view } = this.state;
    if (!view.width) return;
    if (this.baseView !== view) {
      if (this.baseView && this.baseDuration > SLOW_FRAME_MS) {
        clearTimeout(this.settleTimer);
        this.settleTimer = window.setTimeout(() => this.invalidate(), SETTLE_MS);
      } else {
        this.drawBase(view);
      }
    }

    const { context, baseView } = this;
    const ratio = this.canvas.width / view.width;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.fillStyle = CANVAS_COLOR;
    context.fillRect(0, 0, view.width, view.height);
    if (baseView) {
      const [x, y] = toScreen(view, toDrawing(baseView, [0, 0]));
      const zoom = view.scale / baseView.scale;
      context.globalAlpha = this.overlay ? this.strength : 1;
      context.drawImage(this.base, x, y, view.width * zoom, view.height * zoom);
      context.globalAlpha = 1;
    }
    if (this.overlay) {
      context.save();
      this.overlay.draw({
        context,
        view,
        origin: this.origin,
        inDrawing: (draw) => {
          context.save();
          this.applyDrawingTransform(context, view);
          draw();
          context.restore();
        },
        toScreen: (point) => toScreen(view, point),
      });
      context.restore();
    } else {
      this.drawHighlight(this.hovered, 1.5, 0.8);
      this.drawHighlight(this.selected, 2.5, 1);
    }
    this.drawMarkers();
  }

  private applyDrawingTransform(context: CanvasRenderingContext2D, view: Viewport): void {
    const ratio = this.canvas.width / view.width;
    const scale = view.scale * ratio;
    context.setTransform(
      scale,
      0,
      0,
      -scale,
      (view.width / 2) * ratio + (this.origin[0] - view.center[0]) * scale,
      (view.height / 2) * ratio - (this.origin[1] - view.center[1]) * scale,
    );
  }

  private drawBase(view: Viewport): void {
    const started = performance.now();
    const context = this.baseContext;
    const ratio = this.canvas.width / view.width;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.fillStyle = CANVAS_COLOR;
    context.fillRect(0, 0, this.base.width, this.base.height);

    const [left, top] = toDrawing(view, [0, 0]);
    const [right, bottom] = toDrawing(view, [view.width, view.height]);
    const inView = ({ min, max }: Extents) =>
      max[0] >= left && min[0] <= right && max[1] >= bottom && min[1] <= top;

    this.applyDrawingTransform(context, view);
    context.lineJoin = "round";
    context.lineCap = "butt";
    for (const { layer, kind, color, width, path, extents } of this.batches) {
      if (this.hiddenLayers.has(layer) || !inView(extents)) continue;
      context.globalAlpha = ALPHA[kind];
      if (kind === "stroke") {
        context.strokeStyle = color;
        context.lineWidth = Math.max(width, 1.1 / view.scale);
        context.stroke(path);
      } else {
        context.fillStyle = color;
        context.fill(path, kind === "fill" ? "nonzero" : "evenodd");
      }
    }
    context.globalAlpha = 1;

    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    for (const { entity, color } of this.points) {
      if (this.hiddenLayers.has(entity.layer)) continue;
      const [x, y] = toScreen(view, entity.position);
      if (x < 0 || y < 0 || x > view.width || y > view.height) continue;
      context.fillStyle = color;
      context.fillRect(x - 2, y - 0.5, 4, 1);
      context.fillRect(x - 0.5, y - 2, 1, 4);
    }
    for (const { entity, color, extents } of this.texts) {
      if (this.overlay && this.omitted.has(entity.id)) continue;
      const pixels = entity.height * view.scale;
      if (pixels < MIN_BLOCK_PIXELS || this.hiddenLayers.has(entity.layer) || !inView(extents)) continue;
      if (pixels < MIN_TEXT_PIXELS) drawTextBlock(context, view, entity, color);
      else this.drawText(context, view, entity, color);
    }

    this.baseView = view;
    // Canvas calls only record what to draw. The real cost shows in when the next frame can start.
    requestAnimationFrame(() => {
      this.baseDuration = performance.now() - started;
    });
  }

  private drawText(
    context: CanvasRenderingContext2D,
    view: Viewport,
    entity: EntityOf<"text">,
    color: string,
  ): void {
    const height = entity.height * view.scale;
    const lines = this.linesOf(entity);
    const block = height * (1 + (lines.length - 1) * LINE_SPACING);
    // Baseline of the first line, below the insertion point.
    const first = {
      baseline: height - block,
      bottom: height - block,
      middle: height - block / 2,
      top: height,
    }[entity.valign];
    context.save();
    context.translate(...toScreen(view, entity.position));
    context.rotate((-entity.rotation * Math.PI) / 180);
    context.fillStyle = color;
    context.font = `${height / CAP_HEIGHT}px ${FONT}`;
    context.textAlign = entity.halign;
    lines.forEach((line, index) => context.fillText(line, 0, first + index * height * LINE_SPACING));
    context.restore();
  }

  private linesOf(entity: EntityOf<"text">): string[] {
    let lines = this.wrapped.get(entity.id);
    if (!lines) {
      const { context } = this;
      const size = 100;
      context.save();
      context.font = `${size / CAP_HEIGHT}px ${FONT}`;
      lines = textLines(entity, (line) => (context.measureText(line).width / size) * entity.height);
      context.restore();
      this.wrapped.set(entity.id, lines);
    }
    return lines;
  }

  private drawHighlight(entities: readonly Entity[], pixels: number, alpha: number): void {
    if (!entities.length) return;
    const { context } = this;
    const { view } = this.state;
    const path = new Path2D();
    const areas = new Path2D();
    for (const entity of entities) {
      tracePath(entity.type === "hatch" || entity.type === "solid" ? areas : path, entity, this.origin);
    }
    context.save();
    context.globalAlpha = alpha;
    context.strokeStyle = ACCENT;
    context.fillStyle = ACCENT;
    context.lineJoin = "round";
    this.applyDrawingTransform(context, view);
    context.lineWidth = pixels / view.scale;
    context.stroke(path);
    context.stroke(areas);
    context.globalAlpha = alpha * 0.25;
    context.fill(areas, "evenodd");
    context.globalAlpha = alpha;
    const ratio = this.canvas.width / view.width;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    for (const entity of entities) {
      if (entity.type === "text") this.drawText(context, view, entity, ACCENT);
      if (entity.type === "point") {
        const [x, y] = toScreen(view, entity.position);
        context.strokeRect(x - 4, y - 4, 8, 8);
      }
    }
    context.restore();
  }

  private drawMarkers(): void {
    const { context } = this;
    const { view } = this.state;
    this.markers.points.forEach((point, index) => {
      const [x, y] = toScreen(view, point);
      const active = index === this.markers.active;
      context.beginPath();
      context.arc(x, y, active ? 12 : 6, 0, 2 * Math.PI);
      context.strokeStyle = MARKER;
      context.lineWidth = active ? 2 : 1.25;
      context.stroke();
    });
  }

  private buildBatches(): Batch[] {
    const { min, max } = this.scene.extents;
    const tiled = this.scene.drawn.length > TILE_THRESHOLD;
    const tile = (extents: Extents, axis: 0 | 1) => {
      const size = max[axis] - min[axis];
      const middle = (extents.min[axis] + extents.max[axis]) / 2;
      return size ? Math.floor(((middle - min[axis]) / size) * TILES) : 0;
    };

    const batches = new Map<string, Batch>();
    for (const { entity, extents } of this.scene.drawn) {
      const color = readableColor(entity.color ?? this.layerColors.get(entity.layer) ?? "#ffffff");
      if (entity.type === "text") {
        this.texts.push({ entity, color, extents });
        continue;
      }
      if (entity.type === "point") {
        this.points.push({ entity, color });
        continue;
      }
      const kind =
        entity.type === "solid" ? "fill" : entity.type !== "hatch" ? "stroke" : entity.solid ? "tint" : "pale";
      const width = entity.type === "polyline" ? (entity.width ?? 0) : 0;
      // Hatches use the even-odd rule, which only works within one hatch: two in one path would cancel out.
      const position = entity.type === "hatch" ? entity.id : tiled ? `${tile(extents, 0)},${tile(extents, 1)}` : "";
      const key = JSON.stringify([entity.layer, color, kind, width, position]);
      let batch = batches.get(key);
      if (!batch) {
        batch = { layer: entity.layer, color, kind, width, path: new Path2D(), extents };
        batches.set(key, batch);
      }
      batch.extents = mergeExtents(batch.extents, extents)!;
      tracePath(batch.path, entity, this.origin);
    }
    // Areas below lines, so that a hatch never covers the walls it belongs to.
    const order = { pale: 0, tint: 1, fill: 2, stroke: 3 };
    return [...batches.values()].sort((a, b) => order[a.kind] - order[b.kind]);
  }
}

function drawTextBlock(
  context: CanvasRenderingContext2D,
  view: Viewport,
  entity: EntityOf<"text">,
  color: string,
): void {
  context.beginPath();
  for (const corner of textBox(entity)) context.lineTo(...toScreen(view, corner));
  context.globalAlpha = 0.3;
  context.fillStyle = color;
  context.fill();
  context.globalAlpha = 1;
}
