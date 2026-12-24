/**
 * The 3D view: draws a model, turns pointer input into camera moves and selections. Knows nothing about
 * React or the plan. Nothing moves by itself, so a picture is only drawn when something changed.
 */
import {
  type BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  DoubleSide,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  MOUSE,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  Raycaster,
  SRGBColorSpace,
  Scene,
  Sprite,
  SpriteMaterial,
  TOUCH,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { type Box, DIRECTIONS, type Pose, type ViewName, clipping, frame, radiusOf } from "./camera";
import { type Place, type Vec3, toDrawing } from "./place";
import { type SolidModel, around, release } from "./read";

const BACKGROUND = "#131619";
const ACCENT = "#5fb0ea";
/** Darker, because the light makes it brighter. */
const SELECTED = "#3f92cf";
const LINES = "#2b3035";
const FOV = 45;
/** Pointers that move less than this many pixels click. */
const CLICK_DISTANCE = 4;
const LABEL_PIXELS = 24;
const NOTHING: ReadonlySet<string> = new Set();

interface Item {
  key: string;
  /** The part that has to be visible: itself, or the wall of an opening. */
  owner: string;
  box: Box;
  mesh: Mesh<BufferGeometry, MeshLambertMaterial>;
  lines: LineSegments<BufferGeometry, LineBasicMaterial>;
  /** Null for an opening, which is only drawn when it is selected or pointed at. */
  color: string | null;
}

export interface ViewerState {
  /** What the pointer is on: X, Y and height in drawing units. */
  cursor: Vec3 | null;
}

export interface Label {
  text: string;
  at: Vec3;
}

interface Options {
  /** Where the camera was before, or null to show everything. */
  pose: Pose | null;
  /** `extend`: add to the selection, or take out of it. */
  onSelect: (key: string | null, extend: boolean) => void;
}

const vec = ({ x, y, z }: Vector3): Vec3 => [x, y, z];

export class SolidViewer {
  private readonly renderer: WebGLRenderer;
  private readonly canvas: HTMLCanvasElement;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FOV);
  private readonly controls: OrbitControls;
  private readonly raycaster = new Raycaster();
  private readonly resizing: ResizeObserver;
  private readonly fills = new Map<string, MeshLambertMaterial>();
  private readonly strokes = {
    plain: new LineBasicMaterial({ color: LINES }),
    strong: new LineBasicMaterial({ color: ACCENT }),
    // Shows a selected element through the walls in front of it.
    behind: new LineBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.45, depthTest: false }),
  };
  private readonly labels = new Group();
  private readonly behind = new Group();

  private model: SolidModel | null = null;
  private place: Place | null = null;
  private content = new Group();
  private items = new Map<string, Item>();
  private selection = NOTHING;
  private hidden = NOTHING;
  private hovered: string | null = null;

  private state: ViewerState = { cursor: null };
  private readonly listeners = new Set<() => void>();
  /** Something changed since the last picture. */
  private outdated = false;
  private frameRequest = 0;
  /** The pointer has moved since it was last looked up. */
  private pointer: { x: number; y: number } | null = null;
  private pressed: { x: number; y: number; id: number } | null = null;
  private placed: boolean;
  /** Shows the same things again after the picture changed its shape. Null once a person moved the camera. */
  private refit: (() => void) | null = null;

  /** Throws when the browser has no WebGL. */
  constructor(
    private readonly container: HTMLElement,
    private readonly options: Options,
  ) {
    this.renderer = new WebGLRenderer({ antialias: true });
    this.renderer.setClearColor(BACKGROUND);
    this.canvas = this.renderer.domElement;
    this.canvas.style.cssText = "display:block;position:absolute;inset:0;touch-action:none";
    container.append(this.canvas);

    // Two lights from different sides, so that walls at a right angle differ.
    const sun = new DirectionalLight("#ffffff", 1.9);
    sun.position.set(-0.45, 1, 0.7);
    const side = new DirectionalLight("#ffffff", 0.6);
    side.position.set(1, 0.3, -0.35);
    this.scene.add(new HemisphereLight("#ffffff", "#8b949d", 1.9), sun, side);
    this.scene.add(this.behind, this.labels);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.zoomToCursor = true;
    this.controls.mouseButtons = { LEFT: MOUSE.ROTATE, MIDDLE: MOUSE.PAN, RIGHT: MOUSE.PAN };
    this.controls.touches = { ONE: TOUCH.ROTATE, TWO: TOUCH.DOLLY_PAN };
    this.controls.addEventListener("change", this.invalidate);
    this.controls.addEventListener("start", this.letGo);
    this.placed = options.pose !== null;
    if (options.pose) this.stand(options.pose);

    this.canvas.addEventListener("pointerdown", this.onPointerDown);
    this.canvas.addEventListener("pointermove", this.onPointerMove);
    this.canvas.addEventListener("pointerup", this.onPointerUp);
    this.canvas.addEventListener("pointercancel", this.onPointerCancel);
    this.canvas.addEventListener("pointerleave", this.onPointerLeave);
    this.canvas.addEventListener("webglcontextrestored", this.invalidate);
    this.resizing = new ResizeObserver(this.resize);
    this.resizing.observe(container);
    this.resize();
  }

  destroy(): void {
    cancelAnimationFrame(this.frameRequest);
    this.frameRequest = -1;
    this.resizing.disconnect();
    this.controls.dispose();
    this.setLabels([]);
    if (this.model) release(this.model);
    for (const material of [...this.fills.values(), ...Object.values(this.strokes)]) material.dispose();
    this.renderer.dispose();
    // Browsers only allow a few of these at a time.
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }

  // --- What is shown ---

  /** Shows another model from the same place. The first one is shown as a whole. */
  setModel(model: SolidModel, place: Place): void {
    this.place = place;
    if (model === this.model) return;
    if (this.model) release(this.model);
    this.model = model;
    this.scene.remove(this.content);
    this.content = new Group();
    this.items = new Map();
    this.hovered = null;
    const add = (item: Omit<Item, "mesh" | "lines">, geometry: BufferGeometry, edges: BufferGeometry, at: Vector3) => {
      const mesh = new Mesh(geometry, this.fill(item.color, "plain"));
      const lines = new LineSegments(edges, this.strokes.plain);
      mesh.position.copy(at);
      lines.position.copy(at);
      if (item.color === null) mesh.renderOrder = lines.renderOrder = 1;
      this.content.add(mesh, lines);
      this.items.set(item.key, { ...item, mesh, lines });
    };
    for (const part of model.parts) {
      const { key, color, box, position } = part;
      add({ key, owner: key, color, box }, part.geometry, part.edges, position);
      for (const opening of part.openings) {
        add({ key: opening.key, owner: key, color: null, box: opening.box }, opening.geometry, opening.edges, position);
      }
    }
    this.scene.add(this.content);
    this.content.updateMatrixWorld(true);
    const radius = radiusOf(model.box);
    this.controls.minDistance = radius / 500;
    this.controls.maxDistance = radius * 20;
    this.paint();
    if (!this.placed) this.look("overview");
  }

  setSelection(selection: ReadonlySet<string>): void {
    this.selection = selection;
    this.paint();
  }

  setHidden(hidden: ReadonlySet<string>): void {
    this.hidden = hidden;
    this.paint();
  }

  /** Short texts that always face the camera. */
  setLabels(labels: readonly Label[]): void {
    for (const sprite of [...this.labels.children] as Sprite[]) {
      sprite.material.map?.dispose();
      sprite.material.dispose();
      this.labels.remove(sprite);
    }
    for (const { text, at } of labels) {
      const sprite = new Sprite(
        new SpriteMaterial({ map: labelTexture(text), depthTest: false, sizeAttenuation: false }),
      );
      sprite.position.set(...at);
      sprite.renderOrder = 3;
      this.labels.add(sprite);
    }
    this.invalidate();
  }

  private isShown(item: Item): boolean {
    return !this.hidden.has(item.owner);
  }

  private fill(color: string | null, state: "plain" | "hovered" | "selected"): MeshLambertMaterial {
    const name = `${color} ${state}`;
    let material = this.fills.get(name);
    if (!material) {
      material = new MeshLambertMaterial({
        color: state === "selected" || !color ? SELECTED : color,
        flatShading: true,
        // Moves faces back a little, so that lines on them are drawn completely.
        polygonOffset: color !== null,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
      if (state === "hovered") material.emissive = new Color(ACCENT).multiplyScalar(0.25);
      if (color === null) {
        // Its faces may point inwards, and the pointer has to find them all the same.
        Object.assign(material, { transparent: true, depthWrite: false, side: DoubleSide });
        material.opacity = state === "selected" ? 0.55 : 0.3;
      }
      this.fills.set(name, material);
    }
    return material;
  }

  /** Gives every object the look of its state. */
  private paint(): void {
    for (const line of [...this.behind.children]) this.behind.remove(line);
    for (const item of this.items.values()) {
      const selected = this.selection.has(item.key);
      const hovered = this.hovered === item.key;
      const shown = this.isShown(item) && (item.color !== null || selected || hovered);
      item.mesh.visible = item.lines.visible = shown;
      item.mesh.material = this.fill(item.color, selected ? "selected" : hovered ? "hovered" : "plain");
      item.lines.material = item.color === null || (hovered && !selected) ? this.strokes.strong : this.strokes.plain;
      if (selected && shown) {
        const line = new LineSegments(item.lines.geometry, this.strokes.behind);
        line.position.copy(item.lines.position);
        line.renderOrder = 2;
        this.behind.add(line);
      }
    }
    this.canvas.style.cursor = this.hovered ? "pointer" : "";
    this.invalidate();
  }

  // --- Camera ---

  /** Null while nothing has been shown yet. */
  get pose(): Pose | null {
    if (!this.placed) return null;
    return { position: vec(this.camera.position), target: vec(this.controls.target) };
  }

  private stand({ position, target }: Pose): void {
    this.controls.target.set(...target);
    this.camera.position.set(...position);
    this.controls.update();
    this.invalidate();
  }

  private boxOf(keys?: ReadonlySet<string>): Box | null {
    const items = [...this.items.values()].filter((item) => (keys ? keys.has(item.key) : this.isShown(item)));
    return around(items.map(({ box }) => box)) ?? this.model?.box ?? null;
  }

  private direction(): Vec3 {
    const { position } = this.camera;
    const { target } = this.controls;
    return [position.x - target.x, position.y - target.y, position.z - target.z];
  }

  private view(box: Box | null, direction: Vec3, margin?: number): void {
    // Without a size, the picture has no shape yet. The first resize does it again.
    if (!box || !this.canvas.clientWidth) return;
    const again = () => this.stand(frame(box, direction, (FOV * Math.PI) / 180, this.camera.aspect, margin));
    again();
    this.refit = again;
    this.placed = true;
  }

  /** Shows all that is visible from a given side. */
  look(name: ViewName): void {
    this.view(this.boxOf(), DIRECTIONS[name]);
  }

  /** Shows all that is visible, or only `keys`, without turning. */
  fit(keys?: ReadonlySet<string>): void {
    this.view(this.boxOf(keys), this.direction(), keys ? 2.4 : undefined);
  }

  /** Makes things look larger by `factor`. */
  zoom(factor: number): void {
    this.letGo();
    this.controls.dollyIn(1 / factor);
  }

  /** Turns the camera around what it looks at, in radians. */
  turn(left: number, up: number): void {
    this.letGo();
    this.controls.rotateLeft(left);
    this.controls.rotateUp(up);
  }

  pan(x: number, y: number): void {
    this.letGo();
    this.controls.pan(x, y);
  }

  private readonly letGo = (): void => {
    this.refit = null;
  };

  // --- Drawing ---

  private readonly invalidate = (): void => {
    this.outdated = true;
    this.frameRequest ||= requestAnimationFrame(this.tick);
  };

  /** A pointer that moves within the same element changes nothing in the picture. */
  private readonly tick = (): void => {
    this.frameRequest = 0;
    if (this.pointer) this.point();
    if (this.outdated) this.draw();
  };

  private readonly draw = (): void => {
    this.outdated = false;
    if (this.model && this.pose) {
      Object.assign(this.camera, clipping(this.model.box, this.pose)).updateProjectionMatrix();
    }
    const pixel = (2 * Math.tan((FOV * Math.PI) / 360)) / Math.max(1, this.canvas.clientHeight);
    for (const sprite of this.labels.children) sprite.scale.setScalar(LABEL_PIXELS * pixel);
    this.renderer.render(this.scene, this.camera);
  };

  private readonly resize = (): void => {
    const { clientWidth, clientHeight } = this.container;
    if (!clientWidth || !clientHeight) return;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(clientWidth, clientHeight);
    this.camera.aspect = clientWidth / clientHeight;
    this.camera.updateProjectionMatrix();
    if (!this.placed && this.model) this.look("overview");
    else this.refit?.();
    // Resizing clears the picture, and waiting for the next frame would show that.
    this.draw();
  };

  // --- Pointer ---

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  readonly getState = (): ViewerState => this.state;

  private setCursor(cursor: Vec3 | null): void {
    if (cursor === this.state.cursor) return;
    this.state = { cursor };
    for (const listener of this.listeners) listener();
  }

  /** The nearest visible thing below a place on the page. */
  private pick(x: number, y: number): { key: string; point: Vector3 } | null {
    const { left, top, width, height } = this.canvas.getBoundingClientRect();
    const place = new Vector2(((x - left) / width) * 2 - 1, 1 - ((y - top) / height) * 2);
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(place, this.camera);
    const items = [...this.items.values()].filter((item) => this.isShown(item));
    const [hit] = this.raycaster.intersectObjects(items.map(({ mesh }) => mesh), false);
    const item = hit && items.find(({ mesh }) => mesh === hit.object);
    return item ? { key: item.key, point: hit.point } : null;
  }

  private point(): void {
    const { x, y } = this.pointer!;
    this.pointer = null;
    const found = this.pick(x, y);
    this.setCursor(found && this.place ? toDrawing(vec(found.point), this.place) : null);
    this.hover(found?.key ?? null);
  }

  private hover(key: string | null): void {
    if (key === this.hovered) return;
    this.hovered = key;
    this.paint();
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    // A second finger zooms or moves the view.
    this.pressed =
      event.isPrimary && event.button === 0 ? { x: event.clientX, y: event.clientY, id: event.pointerId } : null;
    // Scripts that handle the press keep the browser from moving the focus.
    this.container.focus({ preventScroll: true });
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    const { pressed } = this;
    if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > CLICK_DISTANCE) {
      this.pressed = null;
    }
    if (event.pointerType === "touch" || event.buttons) return;
    this.pointer = { x: event.clientX, y: event.clientY };
    this.frameRequest ||= requestAnimationFrame(this.tick);
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    const { pressed } = this;
    this.pressed = null;
    if (pressed?.id !== event.pointerId) return;
    const found = this.pick(event.clientX, event.clientY);
    this.options.onSelect(found?.key ?? null, event.shiftKey || event.ctrlKey || event.metaKey);
  };

  private readonly onPointerCancel = (): void => {
    this.pressed = null;
  };

  private readonly onPointerLeave = (): void => {
    this.pointer = null;
    this.setCursor(null);
    this.hover(null);
  };
}

function labelTexture(text: string): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const context = canvas.getContext("2d")!;
  context.beginPath();
  context.arc(32, 32, 28, 0, Math.PI * 2);
  context.fillStyle = BACKGROUND;
  context.fill();
  context.strokeStyle = context.fillStyle = ACCENT;
  context.lineWidth = 6;
  context.stroke();
  context.font = "600 36px 'IBM Plex Sans Condensed', sans-serif";
  context.textAlign = "center";
  context.fillText(text, 32, 45);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}
