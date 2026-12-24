/** Draws the building model over the drawing and turns pointer input into changes. */
import { type BuildingModel, type Furniture, type Opening, type Point, type Polygon, type Stair, type Wall, arcOf } from "@planform/shared";
import { CANVAS_COLOR } from "@/features/drawing/colors";
import { distance, insideLoops } from "@/features/drawing/geometry";
import type { CanvasOverlay, Frame, Pointer } from "@/features/drawing/renderer";
import { formatArea, formatNumber } from "@/lib/format";
import {
  type ModelElement,
  type Side,
  addColumn,
  addFurniture,
  addOpening,
  addRoom,
  addStair,
  addWall,
  bendWall,
  dragStep,
  elementsOf,
  findWall,
  fitPosition,
  moveElement,
  moveWallEnd,
  offsetWalls,
  smoothBulges,
  updateOpenings,
} from "./edit";
import type { EditorState, PlanEditor } from "./editor";
import { bySize, frontMark } from "./furniture";
import {
  type Ends,
  add,
  along,
  band,
  beside,
  chordOf,
  direction,
  distanceTo,
  leftOf,
  lengthOf,
  openingBand,
  pointAt,
  pointsOf,
  rectangle,
  scaled,
  subtract,
} from "./lines";
import { isUncertain } from "./review";
import { type Snap, rounded, snap } from "./snap";
import { stepLines, walkingLine } from "./stairs";

export const PLAN_COLORS = {
  external: "#e3e7ea",
  internal: "#8f9ba5",
  door: "#dd9a6b",
  window: "#6fd0cf",
  opening: "#a3adb5",
  column: "#b7a0e6",
  stair: "#a3c585",
  furniture: "#c9b896",
  roof: "#e58aa4",
  room: "#e8ebed",
} as const;
const ACCENT = "#5fb0ea";
const WARN = "#f0b03f";
const MUTED = "#a3adb5";
const REMOVED = "#ee7d72";
const FONT = '"IBM Plex Sans Condensed", sans-serif';

const SNAP_PIXELS = 10;
const HANDLE_PIXELS = 9;
/** The handle that bends a wall is this far beside it, so that the wall itself can still be moved. */
const BEND_PIXELS = 20;
/** On shorter walls it would lie between the two other handles. */
const BENDABLE_PIXELS = 70;
const PICK_PIXELS = 5;
/** Walls of unknown thickness are drawn this wide on screen. */
const THIN_PIXELS = 5;

type Drag =
  | { type: "end"; id: string; side: Side }
  | { type: "wall"; id: string; from: Point }
  /** `grab`: from the middle of the wall to the pointer, square to the line between its ends. */
  | { type: "bend"; id: string; grab: number }
  | { type: "opening"; id: string; grab: number }
  | { type: "element"; id: string; from: Point }
  | { type: "shape"; from: Point; to: Point };

interface Options {
  corner: (point: Point, reach: number) => Point | null;
  /** A room was added and needs its name. */
  onNewRoom: () => void;
}

export class PlanOverlay implements CanvasOverlay {
  private hovered: string | null = null;
  private pointer: Pointer | null = null;
  private dragging: Drag | null = null;
  /** Start of the wall that is being drawn. */
  private wallStart: Point | null = null;
  private layout: Layout | null = null;

  constructor(
    private readonly editor: PlanEditor,
    private readonly options: Options,
  ) {}

  private get state(): EditorState {
    return this.editor.getState();
  }

  /** Stops drawing a wall. Returns false when there was nothing to stop. */
  cancel(): boolean {
    if (this.dragging) {
      this.drop(false);
      return true;
    }
    if (!this.wallStart) return false;
    this.wallStart = null;
    return true;
  }

  cursor(): string {
    if (this.state.tool !== "select") return "crosshair";
    if (this.dragging) return "grabbing";
    if (this.pointer && this.grabAt(this.pointer)) return "grab";
    return this.hovered ? "pointer" : "default";
  }

  // --- Input ---

  hover(pointer: Pointer | null): void {
    this.pointer = pointer;
    this.hovered = pointer && this.state.tool === "select" ? this.pick(pointer) : null;
  }

  down(pointer: Pointer): boolean {
    this.pointer = pointer;
    const { tool } = this.state;
    if (tool === "select") this.dragging = this.grabAt(pointer);
    else if (tool === "column" || tool === "stair" || tool === "furniture") {
      const { point } = this.snapped(pointer);
      this.dragging = { type: "shape", from: point, to: point };
    }
    return this.dragging !== null;
  }

  drag(pointer: Pointer): void {
    const { dragging, editor } = this;
    this.pointer = pointer;
    if (!dragging) return;
    const { model } = this.state;
    const step = dragStep(model);
    switch (dragging.type) {
      case "end": {
        const { id, side } = dragging;
        const wall = findWall(model, id);
        if (!wall) return;
        const from = wall[side === "start" ? "end" : "start"];
        const { point } = this.snapped(pointer, from, this.wallsAt(wall[side], pointer.alt ? id : null));
        editor.preview((base) => moveWallEnd(base, id, side, point, pointer.alt));
        break;
      }
      case "wall": {
        const { id, from } = dragging;
        editor.preview((base) => {
          const wall = findWall(base, id);
          if (!wall) return base;
          const chord = chordOf(wall);
          const offset = beside(chord, pointer.point) - beside(chord, from);
          return offsetWalls(base, new Set([id]), rounded(offset, step));
        });
        break;
      }
      case "bend": {
        const { id, grab } = dragging;
        editor.preview((base) => {
          const wall = findWall(base, id);
          if (!wall) return base;
          const chord = chordOf(wall);
          return bendWall(base, id, this.bulgeFor(base, wall, beside(chord, pointer.point) - grab, pointer));
        });
        break;
      }
      case "opening": {
        const { id, grab } = dragging;
        editor.preview((base) => {
          const found = elementsOf(base).get(id);
          if (found?.kind !== "opening") return base;
          const wall = findWall(base, found.element.wall_id);
          if (!wall) return base;
          const position = rounded(along(wall, pointer.point) - grab, step);
          return updateOpenings(base, new Set([id]), {
            position: fitPosition(wall, position, found.element.width),
          });
        });
        break;
      }
      case "element": {
        const [x, y] = subtract(pointer.point, dragging.from);
        editor.preview((base) => moveElement(base, dragging.id, [rounded(x, step), rounded(y, step)]));
        break;
      }
      case "shape":
        dragging.to = this.snapped(pointer).point;
    }
  }

  drop(keep: boolean): void {
    const { dragging, editor } = this;
    this.dragging = null;
    if (dragging?.type !== "shape") {
      if (dragging) editor.endPreview(keep);
      return;
    }
    const { from, to } = dragging;
    const { tool, settings, model } = this.state;
    const step = dragStep(model);
    if (!keep) return;
    const insert = (shape: Furniture["shape"]) =>
      editor.insert((base) =>
        tool === "furniture" ? addFurniture(base, shape, settings.furniture) : addColumn(base, shape),
      );
    if (this.drawsCircle) {
      const radius = distance(from, to);
      if (radius > step) insert({ type: "circle", center: from, radius });
      return;
    }
    if (Math.abs(from[0] - to[0]) <= step || Math.abs(from[1] - to[1]) <= step) return;
    const points = rectangle(from, to);
    if (tool === "stair") editor.insert((base) => addStair(base, points));
    else insert({ type: "polygon", points });
  }

  click(pointer: Pointer): void {
    this.pointer = pointer;
    const { editor } = this;
    const { tool, settings } = this.state;
    switch (tool) {
      case "select":
        editor.select(this.pick(pointer), pointer.shift);
        break;
      case "wall": {
        const { point } = this.snapped(pointer, this.wallStart);
        if (this.wallStart) {
          const line = this.centerLine(this.wallStart, point);
          const added = editor.insert((model) => addWall(model, line, settings.thickness));
          // Clicking the same place again ends the row of walls.
          this.wallStart = added ? point : null;
        } else this.wallStart = point;
        break;
      }
      case "door":
      case "window":
      case "opening": {
        const place = this.openingPlace(pointer);
        if (place) {
          const { wall, position, width } = place;
          editor.insert((model) => addOpening(model, tool, wall.id, position, width));
        }
        break;
      }
      case "room":
        if (editor.insert((model) => addRoom(model, "Room", pointer.point))) this.options.onNewRoom();
    }
  }

  /** The bulge of a wall whose middle is this far to the left of the line between its ends. */
  private bulgeFor(model: BuildingModel, wall: Wall, left: number, { pixel, alt }: Pointer): number {
    const half = lengthOf(chordOf(wall)) / 2;
    const reach = (SNAP_PIXELS / 2) * pixel;
    // Straight, or without a corner to the walls that it meets, if that is close.
    const [best] = (alt ? [] : [0, ...smoothBulges(model, wall.id)])
      .filter((bulge) => Math.abs(bulge * half + left) <= reach)
      .sort((a, b) => Math.abs(a * half + left) - Math.abs(b * half + left));
    return best ?? -rounded(left, dragStep(model)) / half;
  }

  private get drawsCircle(): boolean {
    const { tool, settings } = this.state;
    return (tool === "column" || tool === "furniture") && settings.shapes[tool] === "circle";
  }

  private snapped(pointer: Pointer, from: Point | null = null, except?: ReadonlySet<string>): Snap {
    const { model } = this.state;
    return snap(model, pointer.point, {
      reach: SNAP_PIXELS * pointer.pixel,
      step: dragStep(model),
      from,
      except,
      corner: this.options.corner,
    });
  }

  /** The walls that move when the end at `point` moves. */
  private wallsAt(point: Point, only: string | null): ReadonlySet<string> {
    if (only) return new Set([only]);
    const near = dragStep(this.state.model);
    return new Set(
      this.state.model.walls
        .filter((wall) => distance(wall.start, point) <= near || distance(wall.end, point) <= near)
        .map((wall) => wall.id),
    );
  }

  /** The centre line of a wall whose chosen edge runs from `start` to `end`. */
  private centerLine(start: Point, end: Point): Ends {
    const { thickness, edge } = this.state.settings;
    if (!thickness || edge === "center") return { start, end };
    const shift = scaled(leftOf(direction({ start, end })), (edge === "left" ? -thickness : thickness) / 2);
    return { start: add(start, shift), end: add(end, shift) };
  }

  private openingPlace({ point, pixel }: Pointer): { wall: Wall; position: number; width: number } | null {
    const { model, tool, settings } = this.state;
    const width = tool === "door" || tool === "window" || tool === "opening" ? settings.widths[tool] : null;
    const wall = this.wallNear(point, pixel);
    if (!wall || !width || width > lengthOf(wall)) return null;
    const position = rounded(along(wall, point), dragStep(model));
    return { wall, position: fitPosition(wall, position, width), width };
  }

  private wallNear(point: Point, pixel: number): Wall | null {
    let best: { wall: Wall; away: number } | null = null;
    for (const wall of this.state.model.walls) {
      const away = distanceTo(wall, point) - (wall.thickness ?? 0) / 2;
      if (away <= PICK_PIXELS * pixel && away < (best?.away ?? Infinity)) best = { wall, away };
    }
    return best?.wall ?? null;
  }

  /** The element under the pointer. Small things win over large ones. */
  private pick({ point, pixel }: Pointer): string | null {
    const { model, resolution } = this.state;
    const reach = PICK_PIXELS * pixel;
    for (const opening of model.openings) {
      const wall = findWall(model, opening.wall_id);
      if (!wall) continue;
      const inside =
        Math.abs(along(wall, point) - opening.position) <= opening.width / 2 &&
        Math.abs(beside(wall, point)) <= (wall.thickness ?? 0) / 2 + reach;
      if (inside) return opening.id;
    }
    const isIn = ({ shape }: Pick<Furniture, "shape">) =>
      shape.type === "circle"
        ? distance(shape.center, point) <= shape.radius + reach
        : insideLoops(point, [shape.points]);
    const column = model.columns.find(isIn);
    if (column) return column.id;
    const wall = this.wallNear(point, pixel);
    if (wall) return wall.id;
    const piece = bySize(model).find(isIn);
    if (piece) return piece.id;
    const stair = model.stairs.find(({ outline }) => insideLoops(point, [outline]));
    if (stair) return stair.id;
    const named = model.rooms.find(({ anchor }) => distance(anchor, point) <= 3 * reach);
    if (named) return named.id;
    const space = resolution.rooms.find(({ boundary }) => insideLoops(point, boundary));
    return space?.room_id && elementsOf(model).has(space.room_id) ? space.room_id : null;
  }

  /** What dragging from here would move. Only selected elements move, so that nothing does by accident. */
  private grabAt(pointer: Pointer): Drag | null {
    const { model, selection, suggested } = this.state;
    if (suggested || selection.size !== 1 || pointer.shift) return null;
    const [id = ""] = selection;
    const found = elementsOf(model).get(id);
    if (!found) return null;
    const { point, pixel } = pointer;
    if (found.kind === "wall") {
      const wall = found.element;
      for (const side of ["end", "start"] as const) {
        if (distance(wall[side], point) <= HANDLE_PIXELS * pixel) return { type: "end", id, side };
      }
      const handle = bendHandle(wall, pixel);
      if (handle && distance(handle.at, point) <= HANDLE_PIXELS * pixel) {
        const chord = chordOf(wall);
        return { type: "bend", id, grab: beside(chord, point) - beside(chord, handle.middle) };
      }
    }
    if (this.pick(pointer) !== id) return null;
    switch (found.kind) {
      case "wall":
        return { type: "wall", id, from: point };
      case "opening": {
        const wall = findWall(model, found.element.wall_id);
        return wall && { type: "opening", id, grab: along(wall, point) - found.element.position };
      }
      case "room":
        // The whole room selects its name, but only the name itself can be moved.
        return distance(found.element.anchor, point) <= 3 * PICK_PIXELS * pixel
          ? { type: "element", id, from: point }
          : null;
      default:
        return { type: "element", id, from: point };
    }
  }

  // --- Drawing ---

  draw(frame: Frame): void {
    const { model, resolution, selection, tool } = this.state;
    if (this.layout?.model !== model || this.layout.resolution !== resolution) {
      this.layout = buildLayout(this.state, this.editor.plan, frame.origin);
    }
    const { layout } = this;
    const { context } = frame;
    const pixel = 1 / frame.view.scale;
    context.lineJoin = "round";

    frame.inDrawing(() => {
      context.globalAlpha = 0.07;
      context.fillStyle = ACCENT;
      context.fill(layout.rooms, "evenodd");
      context.fillStyle = context.strokeStyle = PLAN_COLORS.furniture;
      context.globalAlpha = 0.16;
      context.fill(layout.furniture);
      context.globalAlpha = 1;
      context.lineWidth = 1.25 * pixel;
      context.stroke(layout.furniture);
      for (const piece of model.furniture) this.drawFront(frame, piece, pixel);
      context.globalAlpha = 0.72;
      for (const kind of ["internal", "external"] as const) {
        context.fillStyle = PLAN_COLORS[kind];
        context.fill(layout.walls[kind]);
      }
      context.globalAlpha = 0.4;
      context.fillStyle = WARN;
      context.fill(layout.uncertainWalls);
      context.strokeStyle = WARN;
      context.lineWidth = THIN_PIXELS * pixel;
      context.globalAlpha = 0.55;
      context.stroke(layout.thin);
      context.globalAlpha = 1;

      for (const opening of model.openings) this.drawOpening(frame, opening, pixel);

      context.fillStyle = context.strokeStyle = PLAN_COLORS.column;
      context.lineWidth = 1.5 * pixel;
      context.globalAlpha = 0.6;
      context.fill(layout.columns);
      context.globalAlpha = 1;
      context.stroke(layout.columns);
      context.fillStyle = context.strokeStyle = PLAN_COLORS.stair;
      context.globalAlpha = 0.18;
      context.fill(layout.stairs);
      context.globalAlpha = 0.6;
      context.lineWidth = pixel;
      context.stroke(layout.steps);
      context.globalAlpha = 1;
      context.lineWidth = 1.5 * pixel;
      context.stroke(layout.stairs);
      for (const stair of model.stairs) this.drawWay(frame, stair, pixel);

      context.strokeStyle = PLAN_COLORS.roof;
      context.lineWidth = 1.5 * pixel;
      context.stroke(layout.ridges);
      context.lineWidth = pixel;
      context.stroke(layout.slopes);
      context.setLineDash([8 * pixel, 5 * pixel]);
      context.stroke(layout.eaves);

      context.strokeStyle = WARN;
      context.lineWidth = 1.5 * pixel;
      context.setLineDash([5 * pixel, 4 * pixel]);
      context.stroke(layout.uncertain);
      context.fillStyle = context.strokeStyle = REMOVED;
      context.globalAlpha = 0.15;
      context.fill(layout.removed);
      context.globalAlpha = 1;
      context.stroke(layout.removed);
      context.setLineDash([]);

      if (this.hovered && !selection.has(this.hovered)) {
        this.outline(frame, this.hovered, 1.5 * pixel, 0);
      }
      for (const id of selection) this.outline(frame, id, 2.5 * pixel, 0.25);
    });

    this.drawRoomLabels(frame);
    if (selection.size === 1 && tool === "select") this.drawHandles(frame);
    if (tool !== "select") this.drawTool(frame, pixel);
  }

  /** The way up: from a dot to an arrow. Dashed and without either while the direction is not known. */
  private drawWay({ context, origin }: Frame, stair: Stair, pixel: number): void {
    const way = walkingLine(stair).map((point) => subtract(point, origin));
    if (stair.up === "backward") way.reverse();
    const [first, last, before] = [way[0], way.at(-1), way.at(-2)];
    if (!first || !last || !before) return;
    const color = stair.up ? PLAN_COLORS.stair : WARN;
    context.strokeStyle = context.fillStyle = color;
    context.lineWidth = 1.5 * pixel;
    context.beginPath();
    for (const [index, point] of way.entries()) {
      if (index) context.lineTo(...point);
      else context.moveTo(...point);
    }
    if (!stair.up) context.setLineDash([5 * pixel, 4 * pixel]);
    context.stroke();
    context.setLineDash([]);
    if (!stair.up) return;
    context.beginPath();
    context.arc(...first, 3 * pixel, 0, 2 * Math.PI);
    context.fill();
    // On a small screen the arrow stays shorter than the last flight.
    const size = Math.min(10 * pixel, distance(before, last) / 2);
    const back = scaled(direction({ start: last, end: before }), size);
    const side = scaled(leftOf(back), 0.4);
    context.fill(ring([last, add(add(last, back), side), subtract(add(last, back), side)]));
  }

  /** A mark at the side that a bed or a chair is used from. */
  private drawFront({ context, origin }: Frame, piece: Furniture, pixel: number): void {
    const front = frontMark(piece);
    if (!front) return;
    const { at, ahead, size } = front;
    const height = Math.min(7 * pixel, size / 4);
    const tip = subtract(subtract(at, origin), scaled(ahead, height / 2));
    const base = subtract(tip, scaled(ahead, height));
    const side = scaled(leftOf(ahead), height);
    context.fill(ring([tip, add(base, side), subtract(base, side)]));
  }

  private drawOpening({ context, origin }: Frame, opening: Opening, pixel: number, ghost = false): void {
    const wall = findWall(this.state.model, opening.wall_id);
    if (!wall) return;
    const thickness = wall.thickness ?? THIN_PIXELS * pixel;
    const [from, to] = [opening.position - opening.width / 2, opening.position + opening.width / 2];
    /** Along the wall, at a distance to the left of its centre line. */
    const run = (left: number) => pointsOf(wall, from, to, left).map((point) => subtract(point, origin));
    const [right, left] = [run(-thickness / 2), run(thickness / 2)];
    const [a, b, c, d] = [right[0]!, right.at(-1)!, left.at(-1)!, left[0]!];
    if (!ghost) {
      context.fillStyle = CANVAS_COLOR;
      context.fill(ring([...run(-thickness / 2 - pixel), ...run(thickness / 2 + pixel).reverse()]));
    }
    const color = PLAN_COLORS[opening.kind];
    context.strokeStyle = color;
    context.lineWidth = 1.5 * pixel;
    const lines = new Path2D();
    const line = (...points: Point[]) => trace(lines, points);
    line(a, d);
    line(b, c);
    if (opening.kind === "window") {
      line(...right);
      line(...left);
      line(...run(0));
    } else if (opening.kind === "opening") {
      const dashes = new Path2D();
      trace(dashes, right);
      trace(dashes, left);
      context.setLineDash([4 * pixel, 4 * pixel]);
      context.stroke(dashes);
      context.setLineDash([]);
    } else if (opening.swing) {
      const { hinge, side } = opening.swing;
      const [atStart, atEnd] = side === "left" ? [d, c] : [a, b];
      // Leaves are flat, also in a curved wall.
      const way = direction({ start: atStart, end: atEnd });
      const out = scaled(leftOf(way), side === "left" ? 1 : -1);
      const leaves: [Point, Point][] = [];
      if (hinge !== "end") leaves.push([atStart, way]);
      if (hinge !== "start") leaves.push([atEnd, scaled(way, -1)]);
      const radius = opening.width / leaves.length;
      for (const [pivot, inward] of leaves) {
        line(pivot, add(pivot, scaled(out, radius)));
        const from = Math.atan2(out[1], out[0]);
        const to = Math.atan2(inward[1], inward[0]);
        const clockwise = out[0] * inward[1] - out[1] * inward[0] < 0;
        context.lineWidth = pixel;
        const swing = new Path2D();
        swing.arc(...pivot, radius, from, to, clockwise);
        context.stroke(swing);
      }
    } else line(...run(0));
    context.lineWidth = 1.75 * pixel;
    context.stroke(lines);
  }

  private outline({ context, origin }: Frame, id: string, width: number, fill: number): void {
    const path = this.shapeOf(id, origin);
    if (!path) return;
    context.strokeStyle = context.fillStyle = ACCENT;
    if (fill) {
      context.globalAlpha = fill;
      context.fill(path, "evenodd");
      context.globalAlpha = 1;
    }
    context.lineWidth = width;
    context.stroke(path);
  }

  private shapeOf(id: string, origin: Point): Path2D | null {
    const { model, resolution } = this.state;
    const found = elementsOf(model).get(id);
    if (found?.kind !== "room") return found ? outlineOf(found, model, origin) : null;
    const space = resolution.rooms.find(({ room_id }) => room_id === id);
    const path = new Path2D();
    for (const loop of space?.boundary ?? []) path.addPath(ring(loop.map((point) => subtract(point, origin))));
    return path;
  }

  private drawRoomLabels({ context, view, toScreen }: Frame): void {
    const { model, resolution, selection } = this.state;
    const names = new Map(model.rooms.map((room) => [room.id, room]));
    const label = (at: Point, name: string, detail: string | null, color: string) => {
      const [x, y] = toScreen(at);
      if (x < -80 || y < -20 || x > view.width + 80 || y > view.height + 20) return;
      context.textAlign = "center";
      context.lineJoin = "round";
      context.strokeStyle = CANVAS_COLOR;
      const write = (text: string, top: number, font: string, fill: string) => {
        context.font = font;
        context.lineWidth = 3.5;
        context.strokeText(text, x, top);
        context.fillStyle = fill;
        context.fillText(text, x, top);
      };
      write(name, y + (detail ? -1 : 5), `600 14px ${FONT}`, color);
      if (detail) write(detail, y + 14, `12.5px ${FONT}`, MUTED);
    };
    for (const { room_id, area, label_point } of resolution.rooms) {
      const room = room_id ? names.get(room_id) : undefined;
      if (room) names.delete(room.id);
      // Labels in rooms that are tiny on screen would cover everything.
      if (Math.sqrt(area) * view.scale < 42) continue;
      const color = room && selection.has(room.id) ? ACCENT : PLAN_COLORS.room;
      const size = formatArea(area, model.unit, 1);
      label(room?.anchor ?? label_point, room?.name ?? size, room ? size : null, room ? color : MUTED);
    }
    // Names without a closed room around them.
    for (const room of names.values()) label(room.anchor, room.name, null, selection.has(room.id) ? ACCENT : WARN);
  }

  /** Ends and length of the selected wall, and what bends it. */
  private drawHandles(frame: Frame): void {
    const { model, selection, suggested } = this.state;
    const [id = ""] = selection;
    const wall = findWall(model, id);
    if (!wall || suggested) return;
    const { context, toScreen } = frame;
    for (const [side, name] of [
      ["start", "A"],
      ["end", "B"],
    ] as const) {
      const [x, y] = toScreen(wall[side]);
      context.fillStyle = CANVAS_COLOR;
      context.strokeStyle = ACCENT;
      context.lineWidth = 2;
      context.beginPath();
      context.arc(x, y, HANDLE_PIXELS - 0.5, 0, 2 * Math.PI);
      context.fill();
      context.stroke();
      context.fillStyle = ACCENT;
      context.font = `600 11px ${FONT}`;
      context.textAlign = "center";
      context.fillText(name, x, y + 4);
    }
    const handle = bendHandle(wall, 1 / frame.view.scale);
    if (handle) this.drawBendHandle(frame, wall, handle);
    this.drawLength(frame, wall, (wall.thickness ?? 0) / 2);
  }

  /** A small arc in a circle, joined to the wall by a short line. */
  private drawBendHandle({ context, toScreen }: Frame, wall: Wall, { at, middle: from }: BendHandle): void {
    const [x, y] = toScreen(at);
    const [mx, my] = toScreen(from);
    context.strokeStyle = ACCENT;
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(mx, my);
    context.lineTo(x, y);
    context.stroke();
    context.fillStyle = CANVAS_COLOR;
    context.lineWidth = 2;
    context.beginPath();
    context.arc(x, y, HANDLE_PIXELS - 0.5, 0, 2 * Math.PI);
    context.fill();
    context.stroke();
    // The arc in it lies like the wall, with its back to the wall.
    context.lineWidth = 1.5;
    context.beginPath();
    const angle = Math.atan2(my - y, mx - x);
    context.arc(x - 3 * Math.cos(angle), y - 3 * Math.sin(angle), 6, angle - 0.95, angle + 0.95);
    context.stroke();
  }

  /** The length of a line, written next to it. */
  private drawLength({ context, view, toScreen }: Frame, line: Ends, clearance: number): void {
    const [from, to] = [toScreen(line.start), toScreen(line.end)];
    if (distance(from, to) < 60) return;
    const { unit } = this.state.model;
    const arc = arcOf(line);
    const radius = arc ? `, radius ${formatNumber(arc.radius, 2)} ${unit}` : "";
    const text = `${formatNumber(lengthOf(line), 2)} ${unit}${radius}`;
    const [x, y] = toScreen(pointAt(line, lengthOf(line) / 2));
    const angle = readable(from, to);
    context.save();
    context.translate(x, y);
    context.rotate(angle);
    context.font = `600 13px ${FONT}`;
    context.textAlign = "center";
    context.lineWidth = 4;
    context.strokeStyle = CANVAS_COLOR;
    const top = -clearance * view.scale - 7;
    context.strokeText(text, 0, top);
    context.fillStyle = ACCENT;
    context.fillText(text, 0, top);
    context.restore();
  }

  /** What the active tool would add. */
  private drawTool(frame: Frame, pixel: number): void {
    const { context, inDrawing, toScreen, origin } = frame;
    const { tool, settings, model } = this.state;
    const { pointer, dragging } = this;
    const local = (points: readonly Point[]) => points.map((point) => subtract(point, origin));
    const ghost = (path: Path2D) =>
      inDrawing(() => {
        context.fillStyle = context.strokeStyle = ACCENT;
        context.lineWidth = 1.5 * pixel;
        context.globalAlpha = 0.3;
        context.fill(path);
        context.globalAlpha = 1;
        context.stroke(path);
      });

    if (dragging?.type === "shape") {
      const { from, to } = dragging;
      if (this.drawsCircle) {
        ghost(shapePath({ type: "circle", center: from, radius: distance(from, to) }, origin));
        this.drawLength(frame, { start: from, end: to }, 0);
        return;
      }
      const corners = rectangle(from, to);
      ghost(ring(local(corners)));
      const [a, b, c] = corners;
      this.drawLength(frame, { start: a, end: b }, 0);
      this.drawLength(frame, { start: b, end: c }, 0);
      return;
    }
    if (!pointer) return;
    if (tool === "door" || tool === "window" || tool === "opening") {
      const place = this.openingPlace(pointer);
      const added = place && addOpening(model, tool, place.wall.id, place.position, place.width);
      const opening = added?.model.openings.at(-1);
      if (opening) {
        inDrawing(() => this.drawOpening(frame, opening, pixel, true));
        ghost(ring(local(openingBand(place!.wall, opening, place!.wall.thickness ?? 0))));
      }
      return;
    }
    if (tool === "room") return;
    const { point, to } = this.snapped(pointer, tool === "wall" ? this.wallStart : null);
    if (this.wallStart) {
      const line = this.centerLine(this.wallStart, point);
      ghost(ring(local(band(line, settings.thickness ?? 0))));
      this.drawLength(frame, line, (settings.thickness ?? 0) / 2);
    }
    const [x, y] = toScreen(point);
    context.strokeStyle = to ? ACCENT : MUTED;
    context.lineWidth = 1.5;
    if (to === "wall end" || to === "drawing") context.strokeRect(x - 5, y - 5, 10, 10);
    else {
      context.beginPath();
      context.arc(x, y, to ? 4.5 : 2.5, 0, 2 * Math.PI);
      context.stroke();
    }
  }
}

/** The angle of text along a line on screen, so that it is never upside down. */
function readable(from: Point, to: Point): number {
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  return angle > Math.PI / 2 + 0.01 || angle <= -Math.PI / 2 + 0.01 ? angle + Math.PI : angle;
}

interface BendHandle {
  at: Point;
  /** The middle of the wall. */
  middle: Point;
}

/** Where the handle that bends a wall is, in the drawing. It keeps off the side where the length is written. */
export function bendHandle(wall: Wall, pixel: number): BendHandle | null {
  if (distance(wall.start, wall.end) < BENDABLE_PIXELS * pixel) return null;
  const centre = pointAt(wall, lengthOf(wall) / 2);
  // On screen, Y points down.
  const angle = readable([wall.start[0], -wall.start[1]], [wall.end[0], -wall.end[1]]);
  const away = (wall.thickness ?? 0) / 2 + BEND_PIXELS * pixel;
  return { at: add(centre, [-Math.sin(angle) * away, -Math.cos(angle) * away]), middle: centre };
}

// --- Paths that only change with the model ---

interface Layout {
  model: BuildingModel;
  resolution: EditorState["resolution"];
  rooms: Path2D;
  walls: Record<"external" | "internal", Path2D>;
  /** Walls of unknown thickness. */
  thin: Path2D;
  columns: Path2D;
  furniture: Path2D;
  stairs: Path2D;
  steps: Path2D;
  /** The edge of the roof. */
  eaves: Path2D;
  ridges: Path2D;
  /** Hips and valleys, where the slopes of two sides meet. */
  slopes: Path2D;
  /** Outlines of what is not certain. Walls are tinted instead, because dashes would run across their doors. */
  uncertain: Path2D;
  uncertainWalls: Path2D;
  /** What a suggestion would delete. */
  removed: Path2D;
}

function buildLayout({ model, resolution, resolvedModel, suggested }: EditorState, plan: BuildingModel, origin: Point): Layout {
  const layout: Layout = {
    model,
    resolution,
    rooms: new Path2D(),
    walls: { external: new Path2D(), internal: new Path2D() },
    thin: new Path2D(),
    columns: new Path2D(),
    furniture: new Path2D(),
    stairs: new Path2D(),
    steps: new Path2D(),
    eaves: new Path2D(),
    ridges: new Path2D(),
    slopes: new Path2D(),
    uncertain: new Path2D(),
    uncertainWalls: new Path2D(),
    removed: new Path2D(),
  };
  const local = (points: readonly Point[]) => points.map((point) => subtract(point, origin));
  const addPolygon = (path: Path2D, polygon: Polygon) => {
    for (const loop of polygon) path.addPath(ring(local(loop)));
  };
  for (const { boundary } of resolution.rooms) addPolygon(layout.rooms, boundary);

  const resolved = new Map(resolution.walls.map((item) => [item.wall_id, item]));
  const before = elementsOf(resolvedModel);
  for (const wall of model.walls) {
    const found = resolved.get(wall.id);
    const kind = wall.classification ?? found?.exposure ?? "internal";
    if (wall.thickness === null) {
      trace(layout.thin, local(pointsOf(wall)));
      continue;
    }
    // Until the server has worked out the corners of a changed wall, it is drawn as a plain band.
    const path = new Path2D();
    if (found?.footprint.length && before.get(wall.id)?.element === wall) {
      for (const polygon of found.footprint) addPolygon(path, polygon);
    } else path.addPath(ring(local(band(wall, wall.thickness))));
    layout.walls[kind].addPath(path);
    if (isUncertain({ kind: "wall", element: wall })) layout.uncertainWalls.addPath(path);
  }
  for (const { shape } of model.columns) layout.columns.addPath(shapePath(shape, origin));
  for (const { shape } of model.furniture) layout.furniture.addPath(shapePath(shape, origin));
  for (const { outline, flights, landings } of model.stairs) {
    layout.stairs.addPath(ring(local(outline)));
    for (const [start, end] of flights.flatMap(stepLines)) {
      layout.steps.moveTo(...subtract(start, origin));
      layout.steps.lineTo(...subtract(end, origin));
    }
    for (const landing of landings) layout.steps.addPath(ring(local(landing)));
  }

  for (const { outline, lines } of model.roof ? resolution.roofs : []) {
    addPolygon(layout.eaves, outline);
    for (const { kind, start, end } of lines) {
      const path = kind === "ridge" ? layout.ridges : layout.slopes;
      path.moveTo(...subtract(start, origin));
      path.lineTo(...subtract(end, origin));
    }
  }

  const elements = elementsOf(model);
  for (const item of elements.values()) {
    const path = item.kind !== "wall" && isUncertain(item) && outlineOf(item, model, origin);
    if (path) layout.uncertain.addPath(path);
  }
  for (const [id, item] of suggested ? elementsOf(plan) : []) {
    const path = !elements.has(id) && outlineOf(item, plan, origin);
    if (path) layout.removed.addPath(path);
  }
  return layout;
}

/** The outline of an element of `model`. The plan has none for a room. */
function outlineOf(item: ModelElement, model: BuildingModel, origin: Point): Path2D | null {
  const local = (points: readonly Point[]) => points.map((point) => subtract(point, origin));
  switch (item.kind) {
    case "wall":
      return ring(local(band(item.element, item.element.thickness ?? 0)));
    case "opening": {
      const wall = findWall(model, item.element.wall_id);
      return wall ? ring(local(openingBand(wall, item.element, wall.thickness ?? 0))) : null;
    }
    case "stair":
      return ring(local(item.element.outline));
    case "column":
    case "furniture":
      return shapePath(item.element.shape, origin);
    case "room":
      return null;
  }
}

function trace(path: Path2D, points: readonly Point[]): void {
  for (const [index, point] of points.entries()) {
    if (index) path.lineTo(...point);
    else path.moveTo(...point);
  }
}

function ring(points: readonly Point[]): Path2D {
  const path = new Path2D();
  trace(path, points);
  path.closePath();
  return path;
}

function shapePath(shape: Furniture["shape"], origin: Point): Path2D {
  if (shape.type === "polygon") return ring(shape.points.map((point) => subtract(point, origin)));
  const path = new Path2D();
  path.arc(...subtract(shape.center, origin), shape.radius, 0, 2 * Math.PI);
  return path;
}
