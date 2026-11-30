// SPDX-License-Identifier: GPL-3.0-or-later
// Las plantas de una KB (ADR-122 de MAE: el mapa de su sistema, por plantas): la vista lee el modelo
// (floor_model/1, un artefacto de la KB que se lee por la sesión del SharedWorker, con el permiso de la
// KB) y lo enseña. En pantalla ancha, la vista en 3D de MAE (vendor/mae-floors-v2: three.js, tres
// disposiciones, «Estás aquí»), con nuestros mandos alrededor; sin WebGL, la de antes
// (vendor/mae-floors), de respaldo. En el teléfono, una planta a la vez, con sus elementos como enlaces
// a sus páginas. Todo con textContent.
//
// Lo que depende del contrato floor_model/1 está en parseFloorModel (se fija con el ejemplo de MAE).
import {
  ModelError,
  mount as mountFloors,
  parseModel as parseModuleModel,
  ties,
  type FloorsHandle,
} from "../../vendor/mae-floors/src/index.ts";
import type { LayoutName, StackHandle, StackOptions } from "../../vendor/mae-floors-v2/floors.js";
import { mount as mountGraph } from "../../vendor/quartz-chord-graph/mount.js";
import type WaRadioGroup from "@awesome.me/webawesome/dist/components/radio-group/radio-group.js";
import { crearIcono } from "../componentes/iconos.ts";
import type { ClientePestana } from "./pestana.ts";
import { ErrorDeLectura } from "./pestana.ts";
import { uiLanguage } from "./idioma.ts";
import { FLOORS_TEXT, type FloorsText } from "./textos-plantas.ts";

/** What this view uses of a wa-radio-group (Web Awesome). */
type RadioGroup = HTMLElement & Pick<WaRadioGroup, "value">;

/** The id of the map's node in a KB (agreed with MAE; ADR-121 T11 serves it natively later). */
export const FLOOR_MODEL_NODE = "floor-model";

/** The only contract version this view reads. */
export const FLOOR_MODEL_SCHEMA = "floor_model/1";

/** A page of a KB (the model's nodes may document themselves in another KB: a runbook, a policy). */
export interface ModelPage {
  kb: string;
  nodeId: string;
}

export interface FloorModelNode {
  id: string;
  kind: string;
  label: string;
  floor: string;
  page?: ModelPage;
}

export interface FloorModel {
  kb: string;
  /** By `order`. */
  floors: { id: string; label: string; order: number }[];
  nodes: FloorModelNode[];
  /** Nodes with no place on the map, listed aside (with where they live instead). */
  unanchored: { node: string; host: string }[];
  /**
   * Something the model links to is in a KB the reader can't read (`some_hidden`, ADR-122): only
   * that, with no count and no floor, because a count would itself say what the reader can't see.
   */
  someHidden: boolean;
  /** The whole validated answer, for MAE's 3D module (it reads the rest of floor_model/1 itself). */
  raw: Record<string, unknown>;
}

export class InvalidFloorModel extends Error {
  override name = "InvalidFloorModel";
}

/**
 * Reads a floor_model/1 model (MAE's schema: pruebas/datos/plantas/floor_model.schema.json). Checks
 * what this view uses and keeps the rest for the 3D module: what's missing or of another type is an
 * error, never a half-drawn map.
 */
export function parseFloorModel(raw: unknown): FloorModel {
  const o = (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : null) as Record<
    string,
    unknown
  > | null;
  if (!o) throw new InvalidFloorModel("no floors and no nodes");
  if (o["schema"] !== FLOOR_MODEL_SCHEMA)
    throw new InvalidFloorModel(
      `another version (${typeof o["schema"] === "string" ? o["schema"] : "no schema"}; this view reads ${FLOOR_MODEL_SCHEMA})`,
    );
  const text = (v: unknown, what: string): string => {
    if (typeof v !== "string" || v === "") throw new InvalidFloorModel(what);
    return v;
  };
  const page = (v: unknown, what: string): ModelPage | undefined => {
    if (v === undefined) return undefined;
    const r = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
    return {
      kb: text(r["kb"], `${what}.page.kb`),
      nodeId: text(r["node_id"], `${what}.page.node_id`),
    };
  };
  const kb = text(o["kb"], "kb");
  if (!Array.isArray(o["floors"]) || !Array.isArray(o["nodes"]))
    throw new InvalidFloorModel("no floors and no nodes");
  const floors = (o["floors"] as unknown[])
    .map((f, i) => {
      const r = (f ?? {}) as Record<string, unknown>;
      const order = r["order"];
      if (typeof order !== "number" || !Number.isFinite(order))
        throw new InvalidFloorModel(`floors[${String(i)}].order`);
      return {
        id: text(r["id"], `floors[${String(i)}].id`),
        label: text(r["label"], `floors[${String(i)}].label`),
        order,
      };
    })
    .sort((a, b) => a.order - b.order);
  const ids = new Set(floors.map((f) => f.id));
  const nodes = (o["nodes"] as unknown[]).map((n, i) => {
    const r = (n ?? {}) as Record<string, unknown>;
    const floor = text(r["floor"], `nodes[${String(i)}].floor`);
    if (!ids.has(floor)) throw new InvalidFloorModel(`nodes[${String(i)}].floor: no such floor`);
    const p = page(r["page"], `nodes[${String(i)}]`);
    return {
      id: text(r["id"], `nodes[${String(i)}].id`),
      kind: text(r["kind"], `nodes[${String(i)}].kind`),
      label: text(r["label"], `nodes[${String(i)}].label`),
      floor,
      ...(p === undefined ? {} : { page: p }),
    };
  });
  const unanchored = (Array.isArray(o["unanchored"]) ? (o["unanchored"] as unknown[]) : []).map(
    (u, i) => {
      const r = (u ?? {}) as Record<string, unknown>;
      return {
        node: text(r["node"], `unanchored[${String(i)}].node`),
        host: text(r["host"], `unanchored[${String(i)}].host`),
      };
    },
  );
  // Solo `true` dice que falta algo: lo demás (ausente, false, otro tipo) no lo dice.
  return { kb, floors, nodes, unanchored, someHidden: o["some_hidden"] === true, raw: o };
}

/**
 * What the view says when part of the map is in KBs the reader can't read: the same words whatever is
 * hidden and however much (no number, no floor, no name), or nothing when nothing is.
 */
export function hiddenNotice(model: Pick<FloorModel, "someHidden">, t: FloorsText): string | null {
  return model.someHidden ? t.someHidden : null;
}

/** A document tied to a node (ADR-121 D16: the rail), with how it relates: it covers it, or links to it. */
export interface TiedDocument {
  id: string;
  label: string;
  kb: string;
  rel: "covers" | "links-to";
  page?: ModelPage;
}

/**
 * The rail for `node`: the documents tied to it (`tied` groups and `tie_links`), those that cover it
 * first, then those that only link to it. A link whose document isn't in `tied`, or with another rel,
 * is left out (never invented).
 */
export function railFor(model: FloorModel, node: string): TiedDocument[] {
  const groups = Array.isArray(model.raw["tied"]) ? (model.raw["tied"] as unknown[]) : [];
  const docs = new Map<string, { label: string; kb: string; page?: ModelPage }>();
  for (const g of groups) {
    const gr = (g ?? {}) as Record<string, unknown>;
    const kb = typeof gr["kb"] === "string" ? gr["kb"] : "";
    for (const n of Array.isArray(gr["nodes"]) ? (gr["nodes"] as unknown[]) : []) {
      const r = (n ?? {}) as Record<string, unknown>;
      if (typeof r["id"] !== "string" || typeof r["label"] !== "string") continue;
      const pg = (r["page"] ?? null) as Record<string, unknown> | null;
      const page =
        pg && typeof pg["kb"] === "string" && typeof pg["node_id"] === "string"
          ? { kb: pg["kb"], nodeId: pg["node_id"] }
          : undefined;
      docs.set(`${kb}\0${r["id"]}`, { label: r["label"], kb, ...(page ? { page } : {}) });
    }
  }
  const links = Array.isArray(model.raw["tie_links"]) ? (model.raw["tie_links"] as unknown[]) : [];
  const out: TiedDocument[] = [];
  for (const l of links) {
    const r = (l ?? {}) as Record<string, unknown>;
    if (r["dst"] !== node || (r["rel"] !== "covers" && r["rel"] !== "links-to")) continue;
    const d = docs.get(`${String(r["src_kb"])}\0${String(r["src"])}`);
    if (!d) continue;
    out.push({
      id: String(r["src"]),
      label: d.label,
      kb: d.kb,
      rel: r["rel"],
      ...(d.page ? { page: d.page } : {}),
    });
  }
  return out.sort((a, b) => (a.rel === b.rel ? 0 : a.rel === "covers" ? -1 : 1));
}

/** A document of the map's `tied` groups (MAE's ADR-121 D16), as the controls list it. */
export interface GroupDocument {
  id: string;
  label: string;
  page?: ModelPage;
}

/** One `tied` group: the documents of one type from one KB (a runbook KB's procedures, say). */
export interface DocumentGroup {
  kb: string;
  type: string;
  docs: GroupDocument[];
}

const pageOf = (v: unknown): ModelPage | undefined => {
  const pg = (typeof v === "object" && v !== null ? v : null) as Record<string, unknown> | null;
  return pg && typeof pg["kb"] === "string" && typeof pg["node_id"] === "string"
    ? { kb: pg["kb"], nodeId: pg["node_id"] }
    : undefined;
};

/**
 * The `tied` groups in the model's order, each one's documents by label (how a reader looks for one).
 * A group with no readable document is left out; an entry without an id or a label too.
 */
export function documentGroups(model: FloorModel): DocumentGroup[] {
  const groups = Array.isArray(model.raw["tied"]) ? (model.raw["tied"] as unknown[]) : [];
  const out: DocumentGroup[] = [];
  for (const g of groups) {
    const gr = (g ?? {}) as Record<string, unknown>;
    const docs: GroupDocument[] = [];
    for (const n of Array.isArray(gr["nodes"]) ? (gr["nodes"] as unknown[]) : []) {
      const r = (n ?? {}) as Record<string, unknown>;
      if (typeof r["id"] !== "string" || typeof r["label"] !== "string") continue;
      const page = pageOf(r["page"]);
      docs.push({ id: r["id"], label: r["label"], ...(page ? { page } : {}) });
    }
    if (docs.length === 0) continue;
    docs.sort((a, b) => a.label.localeCompare(b.label, "es"));
    out.push({
      kb: typeof gr["kb"] === "string" ? gr["kb"] : "",
      type: typeof gr["type"] === "string" ? gr["type"] : "",
      docs,
    });
  }
  return out;
}

/** An aspect of the map (MAE's ADR-122: backups, emergency accounts…): what it is about. */
export interface MapAspect {
  id: string;
  label: string;
  about: string[];
}

export function aspectsOf(model: FloorModel): MapAspect[] {
  const list = Array.isArray(model.raw["aspects"]) ? (model.raw["aspects"] as unknown[]) : [];
  const out: MapAspect[] = [];
  for (const a of list) {
    const r = (a ?? {}) as Record<string, unknown>;
    if (typeof r["id"] !== "string" || typeof r["label"] !== "string") continue;
    const about = Array.isArray(r["about"])
      ? (r["about"] as unknown[]).filter((x): x is string => typeof x === "string")
      : [];
    out.push({ id: r["id"], label: r["label"], about });
  }
  return out;
}

/** What the rail says about a selection: a node, a document or an aspect, and what it is tied to. */
export interface SelectionSummary {
  kind: "node" | "document" | "aspect";
  label: string;
  page?: ModelPage;
  /** The node's floor (its label), for a node. */
  floor?: string;
  /**
   * For a node, the documents that cover it, then those that link to it; for a document, the nodes it
   * covers, then those it links to; for an aspect, the nodes it is about.
   */
  related: { id: string; label: string; rel: "covers" | "links-to" | "about"; page?: ModelPage }[];
}

/** The rail's summary of `id`, or null for no selection or an id the model doesn't have. */
export function selectionSummary(model: FloorModel, id: string | null): SelectionSummary | null {
  if (id === null) return null;
  const nodeById = new Map(model.nodes.map((n) => [n.id, n]));
  const node = nodeById.get(id);
  if (node) {
    return {
      kind: "node",
      label: node.label,
      ...(node.page ? { page: node.page } : {}),
      floor: model.floors.find((f) => f.id === node.floor)?.label ?? node.floor,
      related: railFor(model, id).map((d) => ({
        id: d.id,
        label: d.label,
        rel: d.rel,
        ...(d.page ? { page: d.page } : {}),
      })),
    };
  }
  for (const g of documentGroups(model)) {
    const doc = g.docs.find((d) => d.id === id);
    if (!doc) continue;
    const links = Array.isArray(model.raw["tie_links"])
      ? (model.raw["tie_links"] as unknown[])
      : [];
    const related: SelectionSummary["related"] = [];
    for (const l of links) {
      const r = (l ?? {}) as Record<string, unknown>;
      if (r["src"] !== id || r["src_kb"] !== g.kb) continue;
      if (r["rel"] !== "covers" && r["rel"] !== "links-to") continue;
      const n = nodeById.get(String(r["dst"]));
      if (!n) continue;
      related.push({
        id: n.id,
        label: n.label,
        rel: r["rel"],
        ...(n.page ? { page: n.page } : {}),
      });
    }
    related.sort((a, b) => (a.rel === b.rel ? 0 : a.rel === "covers" ? -1 : 1));
    return { kind: "document", label: doc.label, ...(doc.page ? { page: doc.page } : {}), related };
  }
  const aspect = aspectsOf(model).find((a) => a.id === id);
  if (aspect) {
    const related: SelectionSummary["related"] = [];
    for (const x of aspect.about) {
      const n = nodeById.get(x);
      if (n)
        related.push({
          id: n.id,
          label: n.label,
          rel: "about",
          ...(n.page ? { page: n.page } : {}),
        });
    }
    return { kind: "aspect", label: aspect.label, related };
  }
  return null;
}

/**
 * The model from a kb/query.get answer for the map node (ADR-122 of MAE, for now: the node's body is a
 * single `#+begin_src json` block). A truncated body (body_truncated) is refused, never parsed: a
 * partial model would draw a wrong map. Exactly one json block; anything else is an error.
 */
export function modelFromNodeAnswer(raw: unknown): unknown {
  const o = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (o["body_truncated"] === true)
    throw new InvalidFloorModel("MAE's answer cut it short (body_truncated)");
  const body = o["body"];
  if (typeof body !== "string") throw new InvalidFloorModel("the page came without its text");
  const blocks = [
    ...body.matchAll(/^[ \t]*#\+begin_src[ \t]+json[^\n]*\n([\s\S]*?)^[ \t]*#\+end_src/gim),
  ];
  if (blocks.length !== 1)
    throw new InvalidFloorModel(
      blocks.length === 0
        ? "the page has no json block for the map"
        : "the page has more than one json block",
    );
  try {
    return JSON.parse(blocks[0]?.[1] ?? "") as unknown;
  } catch {
    throw new InvalidFloorModel("the map's json doesn't parse");
  }
}

/**
 * What is said when the model cannot be read: MAE's refusal by its kind, or why the model doesn't
 * read. The details in brackets (MAE's kind, a field of floor_model/1) stay as they are: they name the
 * failure, in any language.
 */
export function floorsRefusal(e: unknown, t: FloorsText = FLOORS_TEXT[uiLanguage()]): string {
  if (e instanceof ErrorDeLectura && e.kind !== undefined && t.refusals[e.kind] !== undefined)
    return t.refusals[e.kind] ?? "";
  if (e instanceof InvalidFloorModel) return t.unreadable(e.message);
  // Lo demás, con lo que dijo MAE (su kind, o su mensaje), para que el fallo se nombre solo.
  const detail =
    e instanceof ErrorDeLectura && e.kind !== undefined
      ? e.kind
      : e instanceof Error
        ? e.message
        : String(e);
  return t.readFailed(detail.replace(/\s+/g, " ").trim().slice(0, 160));
}

/** The 3D view's layouts, in the switch's order (MAE's LAYOUTS: a unit test holds them equal). */
export const FLOORS_LAYOUTS: readonly LayoutName[] = ["chords", "rings", "bubbles"];

/** The layout when the reader has chosen none in this browser (MAE's DEFAULT_LAYOUT). */
export const DEFAULT_FLOORS_LAYOUT: LayoutName = "chords";

/** Where this browser keeps the reader's layout (only the name of one of FLOORS_LAYOUTS). */
export const FLOORS_LAYOUT_KEY = "mae-web-plantas-disposicion";

export function isFloorsLayout(v: unknown): v is LayoutName {
  return FLOORS_LAYOUTS.includes(v as LayoutName);
}

/**
 * The layout chosen in this browser, or the default: with nothing stored, something else stored, or
 * storage absent or throwing (private, blocked site data). Never throws.
 */
export function storedLayout(storage: Pick<Storage, "getItem"> | undefined): LayoutName {
  try {
    const v = storage?.getItem(FLOORS_LAYOUT_KEY);
    return isFloorsLayout(v) ? v : DEFAULT_FLOORS_LAYOUT;
  } catch {
    return DEFAULT_FLOORS_LAYOUT;
  }
}

/** Keeps the layout chosen; whether it was kept (without storage, it holds for this page only). */
export function storeLayout(
  storage: Pick<Storage, "setItem"> | undefined,
  layout: LayoutName,
): boolean {
  if (storage === undefined || !isFloorsLayout(layout)) return false;
  try {
    storage.setItem(FLOORS_LAYOUT_KEY, layout);
    return true;
  } catch {
    return false;
  }
}

function browserStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** A box on screen (a DOMRect's fields). */
export interface ScreenBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * Where the 3D view draws a selected document's tie lines from (its anchorFor): our list entry's box,
 * only while the reader can see it, drawn (a folded group's entry has no size) and crossing `within`
 * (the window). Otherwise null, and the view draws no line to a place out of sight.
 */
export function visibleAnchor<R extends ScreenBox>(
  rect: R | null | undefined,
  within: ScreenBox,
): R | null {
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  const crosses =
    rect.right > within.left &&
    rect.left < within.right &&
    rect.bottom > within.top &&
    rect.top < within.bottom;
  return crosses ? rect : null;
}

/**
 * The 3D view's theme (its THEME_VARS, and the two more its stylesheet reads): our palette's roles, as
 * var() set on the view's root. The view reads them back computed, so they come as the palette's
 * colours; three.js reads only plain colours (hex, rgb(), hsl(); never color-mix() or 8-digit hex), so
 * each one is a token that is a plain #rrggbb in every palette (pruebas/unidad/vista-plantas.test.ts).
 * When the mode or the palette changes, setTheme() reads them again.
 */
export const FLOORS_THEME: Readonly<Record<string, string>> = {
  "--floors-background": "var(--fondo)",
  "--floors-ink": "var(--texto)",
  "--floors-accent": "var(--tertiary)",
  "--floors-neighbour": "var(--secondary)",
  "--floors-slab": "var(--panel)",
  "--floors-rim": "var(--apagado)",
  "--floors-text": "var(--texto)",
  "--floors-panel": "var(--fondo)",
};

/** What changes the palette on <html> (vendor/mae-sitio/palette.css): the mode, the palette, its accent. */
export const THEME_ATTRIBUTES: readonly string[] = ["data-mode", "data-theme", "data-emphasis"];

/** The model as MAE's modules read it (for ties()). */
type ModuleModel = ReturnType<typeof parseModuleModel>;

/**
 * What hovering an entry marks in the 3D view (its highlight): the map's elements tied to it (ties()
 * of MAE: the same as the view lights when it is selected), itself among them when it is one. Sorted.
 */
export function hoverTargets(model: ModuleModel, id: string): string[] {
  const nodes = new Set(model.nodes.map((n) => n.id));
  return [...ties(model, id).ids].filter((x) => nodes.has(x)).sort();
}

/** «Estás aquí»: on the selection when it is an element of the map; on nothing otherwise. */
export function hereFor(model: FloorModel, selected: string | null): string[] | null {
  return selected !== null && model.nodes.some((n) => n.id === selected) ? [selected] : null;
}

/** What webgl2Available asks a canvas: a WebGL2 context, and how to let it go. */
interface ProbeCanvas {
  getContext(type: "webgl2"): {
    getExtension(name: "WEBGL_lose_context"): { loseContext(): void } | null;
  } | null;
}

/**
 * Whether this browser gives a WebGL2 context (three.js, in MAE's 3D view, needs one): asked once of a
 * canvas of its own and let go at once. Without it, the earlier view is mounted straight away, without
 * loading the 3D one: three.js would log its failure as console errors before the view throws
 * FloorsWebGLUnavailable (Firefox headless), and the flows count those as failures. That catch
 * stays, for a context that the probe gets and three.js doesn't.
 */
export function webgl2Available(
  canvas: () => ProbeCanvas = () => document.createElement("canvas"),
): boolean {
  try {
    const gl = canvas().getContext("webgl2");
    if (gl === null) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/** The value of the floors picker that means no floor focused (all of them). */
const ALL_FLOORS = "";

/** MAE's 3D module (three.js, ~550 kB): loaded the first time a wide floors view opens, once. */
let stackModule: Promise<typeof import("../../vendor/mae-floors-v2/floors.js")> | undefined;
const loadStack = () => (stackModule ??= import("../../vendor/mae-floors-v2/floors.js"));

/** Lo que la vista ancha tiene montado: la de MAE en 3D, o la de antes (sin WebGL). */
type Mounted =
  { kind: "3d"; handle: StackHandle } | { kind: "fallback"; handle: FloorsHandle } | undefined;

/**
 * Mounts the floors view in `root` (the t-plantas template). `nodeHref` gives the editor link of a
 * KB page. Wide, MAE's 3D view (vendor/mae-floors-v2) with our controls around it (Web Awesome:
 * src/componentes/web-awesome.ts): the floors picker, the layout switch and the «you are here» pin,
 * the documents and aspects, and the rail with what the selection is tied to. Without WebGL, the
 * earlier view (vendor/mae-floors; its own lists hidden, estilos.css). Narrow, one floor at a time.
 */
export function mountFloorsView(
  root: ParentNode,
  client: Pick<ClientePestana, "leer">,
  nodeHref: (page: ModelPage) => string,
  /** The id of the KB's map node (how it is found: agreed with MAE), or null if none. */
  locateModel: () => Promise<string | null>,
  /**
   * Corre lo que lee una sola vez, cuando hay sesión con MAE (sesion-lista.ts, SessionGate.once);
   * devuelve con qué cancelarlo al cerrar la vista.
   */
  whenSession: (read: () => void) => () => void,
  /** A KB's title, if known and meaningful (titulo-kb.ts); never its identifier. */
  kbTitle: (kb: string) => string | undefined = () => undefined,
  /** Wide enough for the 3D view (MAE's module); narrower, one floor at a time. */
  wide: MediaQueryList = matchMedia("(min-width: 761px)"),
  /** The view's texts, in the interface language. */
  text: FloorsText = FLOORS_TEXT[uiLanguage()],
): () => void {
  const status = root.querySelector<HTMLElement>("#plantas-estado");
  const picker = root.querySelector<RadioGroup>("#plantas-planta");
  const list = root.querySelector<HTMLElement>("#plantas-elementos");
  if (!status || !picker || !list) return () => undefined;
  let alive = true;
  let model: FloorModel | undefined;
  /** The same model as MAE's module reads it, for its ties() (what a selection reaches). */
  let moduleModel: ModuleModel | undefined;
  const flat = root.querySelector<HTMLElement>("#plantas-2d");
  const wideBox = root.querySelector<HTMLElement>("#plantas-ancho");
  const stage = root.querySelector<HTMLElement>("#plantas-3d");
  const rail = root.querySelector<HTMLElement>("#plantas-rail");
  const floorsPicker = root.querySelector<RadioGroup>("#plantas-pisos");
  const groupsBox = root.querySelector<HTMLElement>("#plantas-grupos");
  const unanchoredBox = root.querySelector<HTMLElement>("#plantas-sin-sitio");
  const hiddenBox = root.querySelector<HTMLElement>("#plantas-oculto");
  const controls = root.querySelector<HTMLElement>("#plantas-mandos");
  const layoutPicker = root.querySelector<RadioGroup>("#plantas-disposicion");
  const hereButton = root.querySelector<HTMLButtonElement>("#plantas-aqui");
  // Los textos de la plantilla (t-plantas), en el idioma de la interfaz; la vista, con su idioma.
  // La raíz es la propia hoja (#plantas) en la carcasa; si no, la que lleva dentro.
  const sheet =
    root instanceof HTMLElement && root.matches("#plantas")
      ? root
      : root.querySelector<HTMLElement>("#plantas");
  const lang = text === FLOORS_TEXT.es ? "es" : "en";
  if (sheet) sheet.lang = lang;
  const title = root.querySelector("#plantas h1");
  if (title) title.textContent = text.title;
  picker.setAttribute("label", text.floor);
  floorsPicker?.setAttribute("label", text.floor);
  list.setAttribute("aria-label", text.floorListLabel);
  stage?.setAttribute("aria-label", text.stageLabel);
  groupsBox?.setAttribute("aria-label", text.groupsLabel);
  layoutPicker?.setAttribute("label", text.layout);
  if (hereButton) hereButton.textContent = text.here;
  let view: Mounted;
  let selected: string | null = null;
  /** The pin's switch: on until the reader turns it off (for this page). */
  let hereOn = hereButton?.getAttribute("aria-pressed") !== "false";
  /** Each wide mount, numbered: a module that arrives after the view changed mounts nothing. */
  let generation = 0;
  const storage = browserStorage();

  /** A label, as a link to its page when it has one. */
  const labelled = (label: string, page: ModelPage | undefined): HTMLElement => {
    if (page === undefined) {
      const span = document.createElement("span");
      span.textContent = label;
      return span;
    }
    const a = document.createElement("a");
    a.href = nodeHref(page);
    a.textContent = label;
    return a;
  };

  /** The documents tied to a node (the phone's list): what covers it and, fainter, what only links here. */
  const documentList = (docs: readonly TiedDocument[]) => {
    const ul = document.createElement("ul");
    ul.className = "plantas-documentos";
    for (const d of docs) {
      const li = document.createElement("li");
      li.dataset["rel"] = d.rel;
      li.append(d.rel === "covers" ? text.coversIt : text.linksHere, labelled(d.label, d.page));
      ul.append(li);
    }
    return ul;
  };

  /** Selects in the view mounted (the 3D one or the fallback); it calls onSelect back. */
  const select = (id: string | null): void => {
    view?.handle.select(id);
  };
  /** Hovering an entry marks, in the 3D view, what it is tied to; leaving, nothing. */
  const highlight = (id: string | null) => {
    if (view?.kind !== "3d") return;
    view.handle.highlight(id === null || !moduleModel ? null : hoverTargets(moduleModel, id));
  };

  /** An entry of our lists: selecting it in the view (its ties light up, and the rail tells them). */
  const entryButton = (id: string, label: string): HTMLButtonElement => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "plantas-entrada";
    b.dataset["id"] = id;
    b.textContent = label;
    b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", () => {
      select(selected === id ? null : id);
    });
    const mark = () => {
      highlight(id);
    };
    const unmark = () => {
      highlight(null);
    };
    b.addEventListener("pointerenter", mark);
    b.addEventListener("pointerleave", unmark);
    b.addEventListener("focus", mark);
    b.addEventListener("blur", unmark);
    return b;
  };

  /** The rail beside the 3D view: the selection, its page, and what it is tied to (each, selectable). */
  const paintRail = (id: string | null) => {
    if (!rail || !model) return;
    const summary = selectionSummary(model, id);
    if (!summary) {
      const p = document.createElement("p");
      p.className = "clave-ayuda";
      p.textContent = text.pickSomething;
      rail.replaceChildren(p);
      return;
    }
    const kind = document.createElement("p");
    kind.className = "plantas-tipo";
    kind.textContent =
      summary.floor === undefined
        ? text.kind[summary.kind]
        : `${text.kind[summary.kind]} · ${summary.floor}`;
    const h = document.createElement("h2");
    h.append(labelled(summary.label, summary.page));
    const parts: HTMLElement[] = [kind, h];
    const headings: Partial<Record<string, string>> = text.related[summary.kind];
    for (const [rel, heading] of Object.entries(headings)) {
      const items = summary.related.filter((r) => r.rel === rel);
      if (items.length === 0) continue;
      const section = document.createElement("section");
      section.className = "plantas-ligados";
      section.dataset["rel"] = rel;
      const h3 = document.createElement("h3");
      h3.textContent = heading ?? "";
      const ul = document.createElement("ul");
      for (const r of items) {
        const li = document.createElement("li");
        li.append(entryButton(r.id, r.label));
        ul.append(li);
      }
      section.append(h3, ul);
      parts.push(section);
    }
    if (summary.related.length === 0) {
      const none = document.createElement("p");
      none.className = "clave-ayuda";
      none.textContent = text.nothingRelated[summary.kind];
      parts.push(none);
    }
    rail.replaceChildren(...parts);
  };

  /** What the selection reaches, on our controls: the entry chosen, the ones tied, the floors reached. */
  const markSelection = () => {
    if (!model) return;
    const reach = moduleModel ? ties(moduleModel, selected).ids : new Set<string>();
    for (const b of groupsBox?.querySelectorAll<HTMLButtonElement>("button[data-id]") ?? []) {
      const id = b.dataset["id"] ?? "";
      b.setAttribute("aria-pressed", String(id === selected));
      b.toggleAttribute("data-tied", id !== selected && reach.has(id));
    }
    const floors = new Set(model.nodes.filter((n) => reach.has(n.id)).map((n) => n.floor));
    for (const r of floorsPicker?.querySelectorAll<HTMLElement>("wa-radio") ?? [])
      r.toggleAttribute("data-reached", floors.has(r.getAttribute("value") ?? ""));
  };

  const onSelect = (id: string | null) => {
    selected = id;
    paintRail(id);
    markSelection();
    if (view?.kind !== "3d" || !model) return;
    view.handle.setHere(hereFor(model, id));
    // Lo marcado al pasar por una entrada se va: la entrada pudo irse con el rail repintado (sin «blur»).
    view.handle.highlight(null);
  };

  const radio = (value: string, label: string, appearance?: "button"): HTMLElement => {
    const r = document.createElement("wa-radio");
    r.setAttribute("value", value);
    if (appearance) r.setAttribute("appearance", appearance);
    r.textContent = label;
    return r;
  };

  /** The floors, highest first (as they are stacked), and «Todas»: picking one focuses it. */
  const paintFloorsPicker = () => {
    if (!model || !floorsPicker) return;
    floorsPicker.replaceChildren(
      radio(ALL_FLOORS, text.allFloors),
      ...[...model.floors].reverse().map((f) => radio(f.id, f.label)),
    );
    floorsPicker.value = ALL_FLOORS;
  };
  const pickFloor = () => {
    const v = floorsPicker?.value ?? ALL_FLOORS;
    view?.handle.focus(v === ALL_FLOORS ? null : String(v));
  };
  /** The view focused a floor itself (PageUp, PageDown, Esc): the picker follows. */
  const onFocus = (floor: string | null) => {
    const v = floor ?? ALL_FLOORS;
    if (floorsPicker && floorsPicker.value !== v) floorsPicker.value = v;
  };

  /** The layout switch (Cuerdas, Anillos, Globos), on the reader's choice. */
  const paintLayoutPicker = (layout: LayoutName) => {
    if (!layoutPicker) return;
    layoutPicker.replaceChildren(...FLOORS_LAYOUTS.map((l) => radio(l, text.layouts[l], "button")));
    layoutPicker.value = layout;
  };
  const pickLayout = () => {
    const v = layoutPicker?.value;
    if (view?.kind === "3d" && isFloorsLayout(v)) view.handle.setLayout(v);
  };
  /** The view switched layouts: kept for this browser, and the switch shows it. */
  const onLayout = (layout: LayoutName) => {
    storeLayout(storage, layout);
    if (layoutPicker && layoutPicker.value !== layout) layoutPicker.value = layout;
  };
  const toggleHere = () => {
    hereOn = !hereOn;
    hereButton?.setAttribute("aria-pressed", String(hereOn));
    if (view?.kind === "3d") view.handle.showHere(hereOn);
  };

  /** Our entry for a document or an aspect, for the view's tie lines, while it is in sight. */
  const anchorFor = (id: string): DOMRect | null => {
    const b = [...(groupsBox?.querySelectorAll<HTMLElement>("button[data-id]") ?? [])].find(
      (e) => e.dataset["id"] === id,
    );
    if (!b) return null;
    // Dentro de un grupo plegado no se ve, aunque el navegador le dé caja.
    if (b.closest("wa-details:not([open])")) return null;
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    return visibleAnchor(b.getBoundingClientRect(), {
      left: 0,
      top: 0,
      right: vw,
      bottom: vh,
      width: vw,
      height: vh,
    });
  };

  const group = (
    summary: string,
    where: string,
    count: number,
    items: HTMLElement[],
    open: boolean,
  ): HTMLElement => {
    const d = document.createElement("wa-details");
    d.className = "plantas-grupo";
    // Sin caja, como una carpeta del explorador del sitio.
    d.setAttribute("appearance", "plain");
    if (open) d.setAttribute("open", "");
    const s = document.createElement("span");
    s.slot = "summary";
    s.className = "plantas-grupo-titulo";
    const name = document.createElement("span");
    name.textContent = summary;
    const tag = document.createElement("wa-tag");
    tag.setAttribute("size", "s");
    tag.setAttribute("variant", "neutral");
    tag.setAttribute("appearance", "filled");
    tag.textContent = String(count);
    s.append(name, tag);
    if (where !== "") {
      const w = document.createElement("span");
      w.className = "plantas-grupo-kb";
      w.textContent = where;
      s.append(w);
    }
    const ul = document.createElement("ul");
    ul.className = "plantas-entradas";
    ul.append(...items);
    // Nuestro icono en sus ranuras (web-awesome.ts: los suyos no se piden); abierto, lo gira 90°.
    const icon = (slot: string) => {
      const svg = crearIcono("adelante");
      svg.setAttribute("slot", slot);
      return svg;
    };
    d.append(s, icon("expand-icon"), icon("collapse-icon"), ul);
    return d;
  };
  const entry = (id: string, label: string): HTMLElement => {
    const li = document.createElement("li");
    li.append(entryButton(id, label));
    return li;
  };
  /** The documents, by their `tied` group, and the aspects: each group folds. */
  const paintGroups = () => {
    if (!model || !groupsBox) return;
    const groups = documentGroups(model);
    const aspects = aspectsOf(model);
    // Con pocos, abiertos; con muchos (el mapa de verdad: ~25), plegados, y se abre el que se busca.
    const few = groups.reduce((n, g) => n + g.docs.length, 0) + aspects.length <= 12;
    groupsBox.replaceChildren(
      ...groups.map((g) =>
        group(
          // El nombre, del catálogo (nunca el tipo tal cual); la KB, por su título si se sabe.
          text.documentTypes[g.type] ?? text.documents,
          kbTitle(g.kb) ?? "",
          g.docs.length,
          g.docs.map((d) => entry(d.id, d.label)),
          few,
        ),
      ),
      ...(aspects.length > 0
        ? [
            group(
              text.aspects,
              "",
              aspects.length,
              aspects.map((a) => entry(a.id, a.label)),
              few,
            ),
          ]
        : []),
    );
  };

  /** What has no place on the map, with where it lives instead (wide and narrow alike). */
  const paintUnanchored = () => {
    if (!model || !unanchoredBox) return;
    if (model.unanchored.length === 0) {
      unanchoredBox.hidden = true;
      return;
    }
    const title = document.createElement("strong");
    title.textContent = text.unanchored;
    const ul = document.createElement("ul");
    for (const u of model.unanchored) {
      const n = model.nodes.find((x) => x.id === u.node);
      const li = document.createElement("li");
      li.append(labelled(n?.label ?? u.node, n?.page), text.unanchoredWhere(u.host));
      ul.append(li);
    }
    unanchoredBox.replaceChildren(title, ul);
    unanchoredBox.hidden = false;
  };

  /** Part of the map is in KBs the reader can't read: said, and only that. */
  const paintHidden = () => {
    if (!model || !hiddenBox) return;
    const notice = hiddenNotice(model, text);
    hiddenBox.textContent = notice ?? "";
    hiddenBox.hidden = notice === null;
  };

  /** The model can't be drawn: said in the status line, and nothing half-drawn. */
  const refuse = (e: unknown) => {
    status.textContent = floorsRefusal(e, text);
    if (wideBox) wideBox.hidden = true;
    if (flat) flat.hidden = true;
  };

  /** The view mounted, and our controls on a clean selection. */
  const mounted = (v: NonNullable<Mounted>) => {
    view = v;
    if (stage) stage.dataset["vista"] = v.kind === "3d" ? "3d" : "respaldo";
    // El cambio de disposición y el «Estás aquí» son de la vista en 3D; la de antes no los tiene.
    if (controls) controls.hidden = v.kind !== "3d";
    selected = null;
    paintFloorsPicker();
    paintGroups();
    onSelect(null);
  };

  /** Without WebGL, the earlier view (vendor/mae-floors), as before the 3D one. */
  const mountFallback = () => {
    if (!model || !stage) return;
    mounted({ kind: "fallback", handle: mountFloors(stage, model.raw, { onSelect }) });
  };

  const mountStack = (mod: Awaited<ReturnType<typeof loadStack>>) => {
    if (!model || !stage) return;
    const layout = storedLayout(storage);
    paintLayoutPicker(layout);
    const options: StackOptions = {
      controls: "host",
      layout,
      theme: { ...FLOORS_THEME },
      locale: lang,
      here: null,
      showHere: hereOn,
      onSelect,
      onFocus,
      onLayout,
      anchorFor,
      focusGraph: mountGraph,
    };
    let handle: StackHandle;
    try {
      handle = mod.mount(stage, model.raw, options);
    } catch (e) {
      if (e instanceof mod.FloorsWebGLUnavailable) {
        mountFallback();
        return;
      }
      if (e instanceof mod.ModelError) {
        refuse(new InvalidFloorModel(e.message));
        return;
      }
      throw e;
    }
    mounted({ kind: "3d", handle });
  };

  const unmount = () => {
    generation++;
    view?.handle.destroy();
    view = undefined;
    if (stage) delete stage.dataset["vista"];
  };

  /** 3D on a wide screen (MAE's module), one floor at a time on a narrow one; switches with the width. */
  const applyMode = () => {
    if (!model || !flat || !wideBox || !stage) return;
    unmount();
    if (!wide.matches) {
      if (unanchoredBox) flat.append(unanchoredBox);
      wideBox.hidden = true;
      flat.hidden = false;
      return;
    }
    try {
      moduleModel = parseModuleModel(model.raw);
    } catch (e) {
      if (!(e instanceof ModelError)) throw e;
      refuse(new InvalidFloorModel(e.message));
      return;
    }
    // Lo que no tiene sitio, al lado, bajo los documentos; en el teléfono, bajo la lista.
    if (unanchoredBox) root.querySelector(".plantas-lado")?.append(unanchoredBox);
    // A la vista antes de montar: la vista en 3D mide su escena al montarse.
    wideBox.hidden = false;
    flat.hidden = true;
    if (!webgl2Available()) {
      mountFallback();
      return;
    }
    const mine = generation;
    loadStack().then(
      (mod) => {
        if (!alive || mine !== generation) return;
        // Lo que falle al montarla (un error del módulo que no es el de sin WebGL), dicho como cualquier
        // negativa, sin dejar la escena vacía ni un rechazo sin atender.
        try {
          mountStack(mod);
        } catch (e) {
          refuse(e);
        }
      },
      (e: unknown) => {
        if (alive && mine === generation) refuse(e);
      },
    );
  };

  /** Esc out of the view (in our lists, the rail): nothing selected. Inside it, the view's own. */
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || selected === null) return;
    select(null);
    e.preventDefault();
  };

  /** The palette or the mode changed: the 3D view reads its colours again (three.js has no CSS). */
  const retheme = () => {
    if (view?.kind === "3d") view.handle.setTheme();
  };
  const themeWatch = new MutationObserver(retheme);
  themeWatch.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [...THEME_ATTRIBUTES],
  });
  const systemDark = matchMedia("(prefers-color-scheme: dark)");

  const paintFloor = () => {
    if (!model) return;
    const floor = String(picker.value ?? "");
    list.replaceChildren(
      ...model.nodes
        .filter((n) => n.floor === floor)
        .map((n) => {
          const li = document.createElement("li");
          li.append(labelled(n.label, n.page));
          // Sus documentos (el «rail»): lo que lo cubre y, más tenue, lo que solo enlaza aquí.
          const docs = model ? railFor(model, n.id) : [];
          if (docs.length > 0) li.append(documentList(docs));
          return li;
        }),
    );
  };

  status.textContent = text.reading;
  const cancelRead = whenSession(() => {
    locateModel()
      .then((node) => {
        if (node === null) throw new ErrorDeLectura("sin el mapa", "not_found");
        return client.leer("kb/query.get", { node_id: node });
      })
      .then(
        (raw) => {
          if (!alive) return;
          try {
            model = parseFloorModel(modelFromNodeAnswer(raw));
          } catch (e) {
            status.textContent = floorsRefusal(e, text);
            return;
          }
          if (model.floors.length === 0) {
            status.textContent = text.noFloors;
            return;
          }
          // En el teléfono, una planta a la vez, de la de arriba a la de abajo; al abrir, la de abajo.
          picker.replaceChildren(...[...model.floors].reverse().map((f) => radio(f.id, f.label)));
          picker.value = model.floors[0]?.id ?? null;
          status.textContent = text.counts(model.floors.length, model.nodes.length);
          paintFloor();
          paintUnanchored();
          paintHidden();
          applyMode();
        },
        (e: unknown) => {
          if (alive) status.textContent = floorsRefusal(e, text);
        },
      );
  });
  picker.addEventListener("change", paintFloor);
  floorsPicker?.addEventListener("change", pickFloor);
  layoutPicker?.addEventListener("change", pickLayout);
  hereButton?.addEventListener("click", toggleHere);
  wideBox?.addEventListener("keydown", onKey);
  wide.addEventListener("change", applyMode);
  systemDark.addEventListener("change", retheme);
  return () => {
    alive = false;
    cancelRead();
    unmount();
    themeWatch.disconnect();
    systemDark.removeEventListener("change", retheme);
    wide.removeEventListener("change", applyMode);
    picker.removeEventListener("change", paintFloor);
    floorsPicker?.removeEventListener("change", pickFloor);
    layoutPicker?.removeEventListener("change", pickLayout);
    hereButton?.removeEventListener("click", toggleHere);
    wideBox?.removeEventListener("keydown", onKey);
  };
}
