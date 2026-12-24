/**
 * State of the correction workspace: the model with its history, the selection, the active tool, and
 * saving. Knows nothing about React or the canvas. Every change is saved by itself.
 */
import type {
  BuildingModel,
  FurnitureKind,
  ModelDocument,
  OpeningKind,
  Resolution,
  SavedModel,
} from "@planform/shared";
import { ApiRequestError } from "@/lib/api";
import { type Added, commonThickness, commonWidth, elementsOf } from "./edit";

export const TOOLS = ["select", "wall", "door", "window", "opening", "column", "stair", "furniture", "room"] as const;
export type Tool = (typeof TOOLS)[number];

export interface ToolSettings {
  /** Thickness of new walls. Null: not known yet. */
  thickness: number | null;
  /** Which edge of the wall is drawn, looking from its start to its end. */
  edge: "center" | "left" | "right";
  widths: Record<OpeningKind, number | null>;
  /** What dragging with a tool draws. */
  shapes: Record<"column" | "furniture", "rectangle" | "circle">;
  furniture: FurnitureKind;
}

export type SaveStatus =
  | { state: "saved" | "pending" | "saving" }
  /** `retry`: a later attempt can work with the same model. */
  | { state: "failed"; message: string; retry: boolean }
  | { state: "conflict"; message: string };

export interface EditorState {
  /** What is on screen, including a drag that has not ended. */
  model: BuildingModel;
  resolution: Resolution;
  /** The model that `resolution` was made for: the last one that was saved. */
  resolvedModel: BuildingModel;
  /** Number of the last saved model. */
  revision: number;
  selection: ReadonlySet<string>;
  tool: Tool;
  settings: ToolSettings;
  save: SaveStatus;
  canUndo: boolean;
  canRedo: boolean;
  /** A person changed the model since it was detected. */
  edited: boolean;
}

type Save = (revision: number, model: BuildingModel) => Promise<SavedModel>;

const SAVE_DELAY_MS = 600;
const RETRY_DELAY_MS = 5000;
const MAX_HISTORY = 200;
const TEMPORARY = new Set(["network_error", "invalid_response", "processor_busy", "processor_unavailable"]);

const NOTHING: ReadonlySet<string> = new Set();

export class PlanEditor {
  private state: EditorState;
  private readonly listeners = new Set<() => void>();
  /** The model without an unfinished drag. */
  private committed: BuildingModel;
  private past: BuildingModel[] = [];
  private future: BuildingModel[] = [];
  private savedModel: BuildingModel;
  private saving = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    document: Pick<ModelDocument, "revision" | "edited" | "model" | "resolution">,
    private readonly send: Save,
  ) {
    const { model, resolution, revision, edited } = document;
    this.committed = this.savedModel = model;
    this.state = {
      model,
      resolution,
      resolvedModel: model,
      revision,
      selection: NOTHING,
      tool: "select",
      settings: {
        // Taken from the plan itself. A plan without walls or doors gives no suggestion.
        thickness: commonThickness(model),
        edge: "center",
        widths: {
          door: commonWidth(model, "door"),
          window: commonWidth(model, "window"),
          opening: commonWidth(model, "opening"),
        },
        shapes: { column: "rectangle", furniture: "rectangle" },
        furniture: "other",
      },
      save: { state: "saved" },
      canUndo: false,
      canRedo: false,
      edited,
    };
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  readonly getState = () => this.state;

  private update(change: Partial<EditorState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  // --- Changes ---

  /** Makes one change that can be undone. */
  apply(change: (model: BuildingModel) => BuildingModel): void {
    this.commit(change(this.committed));
  }

  /** Adds an element and selects it. Returns whether it could be added. */
  insert(create: (model: BuildingModel) => Added | null): string | null {
    const added = create(this.committed);
    if (!added) return null;
    this.commit(added.model, new Set([added.id]));
    return added.id;
  }

  /** Shows a change while the pointer is still down. */
  preview(change: (model: BuildingModel) => BuildingModel): void {
    this.update({ model: change(this.committed) });
  }

  endPreview(keep: boolean): void {
    if (keep) this.commit(this.state.model);
    else this.update({ model: this.committed });
  }

  private commit(model: BuildingModel, selection = this.state.selection): void {
    if (model === this.committed) {
      this.update({ model });
      return;
    }
    this.past = [...this.past, this.committed].slice(-MAX_HISTORY);
    this.future = [];
    this.show(model, selection);
  }

  undo(): void {
    const model = this.past.pop();
    if (!model) return;
    this.future.push(this.committed);
    this.show(model);
  }

  redo(): void {
    const model = this.future.pop();
    if (!model) return;
    this.past.push(this.committed);
    this.show(model);
  }

  private show(model: BuildingModel, selection = this.state.selection): void {
    this.committed = model;
    const elements = elementsOf(model);
    this.update({
      model,
      selection: new Set([...selection].filter((id) => elements.has(id))),
      canUndo: this.past.length > 0,
      canRedo: this.future.length > 0,
      edited: true,
    });
    this.schedule(SAVE_DELAY_MS);
  }

  // --- Interface state ---

  /** Selects an element. With `extend`, adds it to the selection or takes it out. */
  select(id: string | null, extend = false): void {
    let selection: ReadonlySet<string> = id ? new Set([id]) : NOTHING;
    if (extend) {
      const next = new Set(this.state.selection);
      if (id && !next.delete(id)) next.add(id);
      selection = next;
    }
    this.update({ selection });
  }

  selectAll(ids: Iterable<string>): void {
    this.update({ selection: new Set(ids) });
  }

  setTool(tool: Tool): void {
    this.endPreview(false);
    this.update({ tool, selection: tool === "select" ? this.state.selection : NOTHING });
  }

  configure(change: Partial<ToolSettings>): void {
    this.update({ settings: { ...this.state.settings, ...change } });
  }

  // --- Saving ---

  get unsaved(): boolean {
    return this.committed !== this.savedModel;
  }

  private schedule(delay: number): void {
    clearTimeout(this.timer);
    if (this.state.save.state === "conflict") return;
    if (!this.saving) this.update({ save: { state: this.unsaved ? "pending" : "saved" } });
    this.timer = setTimeout(() => void this.saveNow(), delay);
  }

  /** Saves what is not saved yet. Only one request runs at a time, so revisions stay in order. */
  async saveNow(): Promise<void> {
    clearTimeout(this.timer);
    if (this.saving || !this.unsaved || this.state.save.state === "conflict") return;
    const model = this.committed;
    this.saving = true;
    this.update({ save: { state: "saving" } });
    try {
      const { revision, resolution } = await this.send(this.state.revision, model);
      this.saving = false;
      this.savedModel = model;
      this.update({ revision, resolution, resolvedModel: model });
      // More changes may have been made in the meantime.
      this.schedule(0);
    } catch (error) {
      this.saving = false;
      const known = error instanceof ApiRequestError;
      const message = known ? error.message : "The change could not be saved.";
      if (known && error.code === "conflict") {
        this.update({ save: { state: "conflict", message } });
        return;
      }
      const retry = !known || TEMPORARY.has(error.code);
      this.update({ save: { state: "failed", message, retry } });
      if (retry) this.timer = setTimeout(() => void this.saveNow(), RETRY_DELAY_MS);
      else if (this.committed !== model) this.schedule(SAVE_DELAY_MS);
    }
  }
}
