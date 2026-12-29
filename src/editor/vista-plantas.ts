// SPDX-License-Identifier: GPL-3.0-or-later
// Las plantas de una KB (ADR-122 de MAE: el mapa de su sistema, por plantas): la vista lee el modelo
// (floor_model/1: su página, por la sesión del SharedWorker; sin ella, o sin esa página, el que deriva MAE,
// por HTTP; en ambos casos con el permiso de la KB) y lo enseña. En pantalla ancha, la vista en 3D de
// MAE (vendor/mae-floors-v2: three.js, la
// disposición agrupada, el nombre de cada planta en la escena, «Estás aquí»), con nuestros mandos
// alrededor. En el teléfono y sin WebGL, los mismos grupos que la escena (groupTree del módulo) como
// listas anidadas, con cada elemento enlazado a su página. Todo con textContent.
//
// Lo que depende del contrato floor_model/1 está en parseFloorModel (se fija con el ejemplo de MAE).
import { rpcErrorKind, rpcRequest } from "./rpc.ts";
import type {
  FaceplateHandle,
  FaceplatePick,
  FloorModel as ModuleModel,
  FloorTree,
  InspectedPorts,
  StackCamera,
  StackHandle,
  StackOptions,
  StackStrings,
  TreeRegion,
} from "../../vendor/mae-floors-v2/floors.js";
import { mount as mountGraph } from "../../vendor/quartz-chord-graph/mount.js";
import { crearIcono } from "../componentes/iconos.ts";
import type { ClientePestana } from "./pestana.ts";
import { ErrorDeLectura } from "./pestana.ts";
import { ErrorRevision, postRpc, RUTA_CONSULTA_REVISION, type Pedir } from "./revisiones.ts";
import { uiLanguage } from "./idioma.ts";
import { readStorage, storageOrNone, writeStorage } from "./almacen-navegador.ts";
import { FLOORS_TEXT, type FloorsText } from "./textos-plantas.ts";
import {
  findFloorsKb,
  leaveArrival,
  rememberedFloorsKb,
  rememberFloorsKb,
  takeArrival,
  type OtherKb,
} from "./plantas-otra-kb.ts";

/** The id of the map's node in a KB (agreed with MAE; ADR-121 T11 serves it natively later). */
export { FLOOR_MODEL_NODE } from "./rutas.ts";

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
 * MAE's answer to kb/query.get for a page the KB doesn't have (0.14.260: collab_handler
 * require_node_in_kb). The same, on purpose, for a page of another KB and for a KB that didn't load (so
 * nobody probes for ids): in each, the derived map is the one to ask for, and MAE says if it can't.
 */
export const NO_PAGE = "node_not_in_kb";

/** The method of MAE's derived map. */
export const DERIVED_MODEL = "kb/query.floor_model";

/**
 * MAE's derived map of `kb`, by the server (/_/kb/query, with the person's session: MAE 0.14.260 serves
 * kb/query.floor_model on its HTTPS listener, not on /ws). Its result, unparsed; a refusal as an
 * ErrorDeLectura with MAE's kind (only an identifier, else none) and its message: readFloorModel says the
 * message for invalid_params, and floorsRefusal says it (cut short, as text) when there is no kind.
 */
export async function requestDerivedModel(
  kb: string,
  request: Pedir = (u, i) => fetch(u, i),
): Promise<unknown> {
  let answer: unknown;
  try {
    answer = await postRpc(
      RUTA_CONSULTA_REVISION,
      DERIVED_MODEL,
      rpcRequest(DERIVED_MODEL, { kb_id: kb }),
      request,
    );
  } catch (e) {
    // The server's refusal (no session, too many requests, an answer too big: 502) by its kind.
    if (e instanceof ErrorRevision) throw new ErrorDeLectura(e.message, e.kind);
    throw e;
  }
  const o = (typeof answer === "object" && answer !== null ? answer : {}) as Record<
    string,
    unknown
  >;
  const error = o["error"];
  if (typeof error === "object" && error !== null) {
    const e = error as Record<string, unknown>;
    throw new ErrorDeLectura(typeof e["message"] === "string" ? e["message"] : "", rpcErrorKind(e));
  }
  if (!Object.hasOwn(o, "result")) throw new InvalidFloorModel("MAE's answer has no result");
  return o["result"];
}

/**
 * The KB's model, unparsed:
 * - its map page (`node`, the fixed «floor-model»), if the KB has one: a floor_model/1 written into the KB
 *   before MAE derived it (a json block, modelFromNodeAnswer);
 * - else MAE's own, derived from the KB's map type and its pages (`derive`: kb/query.floor_model, ADR-121
 *   T11b; MAE 0.14.260): asked only when MAE says the KB has no such page (NO_PAGE), never on another
 *   refusal.
 * Without a /ws session (`client` null: a directory-group or published-only reader, or offline) the page
 * can't be asked for, so the derived map is, by HTTP. So it is when the page read fails with no kind: the
 * connection, not MAE's refusal (which always has one), and MAE still checks who may have the derived map.
 * MAE's refusal to derive one (invalid_params: no type declares :MAP: in, over its node or port caps, an
 * end-to-end KB) is said with MAE's own reason, as a map that doesn't read; its other refusals, by kind.
 */
export async function readFloorModel(
  client: Pick<ClientePestana, "leer"> | null,
  node: string | null,
  derive: () => Promise<unknown>,
): Promise<unknown> {
  if (client !== null && node !== null) {
    try {
      return modelFromNodeAnswer(await client.leer("kb/query.get", { node_id: node }));
    } catch (e) {
      if (!(e instanceof ErrorDeLectura && (e.kind === NO_PAGE || e.kind === undefined))) throw e;
    }
  }
  try {
    return await derive();
  } catch (e) {
    if (e instanceof ErrorDeLectura && e.kind === "invalid_params")
      throw new InvalidFloorModel(e.message.replace(/\s+/g, " ").trim().slice(0, 300));
    throw e;
  }
}

/**
 * What is said when the model cannot be read: MAE's refusal by its kind, or why the model doesn't
 * read. The details in brackets (MAE's kind, a field of floor_model/1) stay as they are: they name the
 * failure, in any language.
 */
export function floorsRefusal(e: unknown, t: FloorsText = FLOORS_TEXT[uiLanguage()]): string {
  // Only the kinds the texts have (Object.hasOwn: «constructor» is an identifier too, never a text).
  if (e instanceof ErrorDeLectura && e.kind !== undefined && Object.hasOwn(t.refusals, e.kind))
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

/**
 * When this KB has no map (no_map_type): how the view finds the KB that has it and goes there
 * (plantas-otra-kb.ts). Without it (no server session), the refusal alone is said.
 */
export interface FloorsElsewhere {
  /** This KB's id. */
  current: string;
  /** The reader's other KBs, when known and whenever they change; returns how to stop. */
  otherKbs: (on: (kbs: readonly OtherKb[]) => void) => () => void;
  /** Another KB's derived map (requestDerivedModel): resolves if it has one. */
  probe: (kb: string) => Promise<unknown>;
  /** The link to a KB's floors view. */
  floorsHref: (kb: string) => string;
  /** Goes to a KB's floors view, in place of this one (location.replace). */
  go: (kb: string) => void;
  /** Where the found KB is remembered (localStorage), and the arrival line left (sessionStorage). */
  local?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined;
  session?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined;
}

/** Where this browser keeps a KB's camera (the module's StackCamera, as JSON): this, and the KB's id. */
export const FLOORS_CAMERA_KEY = "mae-web-plantas-camara";

export const cameraKey = (kb: string): string => `${FLOORS_CAMERA_KEY}:${kb}`;

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * What of a stored value can be a camera: yaw, tilt and zoom when they are finite numbers, and the
 * target when it is three. Anything else is dropped, never passed on; the module clamps the ranges
 * (and takes Home's value for what is missing).
 */
export function cameraFrom(raw: unknown): Partial<StackCamera> | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const out: Partial<StackCamera> = {};
  if (finite(o["yaw"])) out.yaw = o["yaw"];
  if (finite(o["tilt"])) out.tilt = o["tilt"];
  if (finite(o["zoom"])) out.zoom = o["zoom"];
  const t: unknown = o["target"];
  if (Array.isArray(t) && t.length === 3) {
    const [x, y, z] = t as unknown[];
    if (finite(x) && finite(y) && finite(z)) out.target = [x, y, z];
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/**
 * The camera this browser kept for `kb`, or undefined: with nothing stored, something that isn't a
 * camera, or storage absent or throwing (private, blocked site data). A convenience: never throws.
 */
export function storedCamera(
  storage: Pick<Storage, "getItem"> | undefined,
  kb: string,
): Partial<StackCamera> | undefined {
  try {
    const v = readStorage(storage, cameraKey(kb));
    return v === null ? undefined : cameraFrom(JSON.parse(v));
  } catch {
    return undefined;
  }
}

/** Keeps the camera for `kb`; whether it was kept (without storage, it holds for this page only). */
export function storeCamera(
  storage: Pick<Storage, "setItem"> | undefined,
  kb: string,
  camera: unknown,
): boolean {
  const c = cameraFrom(camera);
  if (c === undefined) return false;
  return writeStorage(storage, cameraKey(kb), JSON.stringify(c));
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
 * The 3D view's theme (its THEME_VARS, and those its stylesheet reads): our palette's roles, as var()
 * set on the view's root. The view reads them back computed, so they come as the palette's colours;
 * three.js reads only plain colours (hex, rgb(), hsl(); never color-mix() or 8-digit hex), so each
 * colour is a token that is a plain #rrggbb in every palette (pruebas/unidad/vista-plantas-3d.test.ts).
 * Links: always drawn, translucent, in the ink; the selection's, in the accent, at 3:1
 * or more against the slab in every palette (the same test). When the mode or the palette changes,
 * setTheme() reads them again.
 *
 * FROM_MAE_SHEET are left to the module's own sheet, which sets them per mode (data-mode, as ours):
 * the rest links' opacity (0.1 light, 0.15 dark), the region blocks' opacity and their tints by kind,
 * and the names' halo (a ring in --floors-slab, so in our slab). The module chooses them per mode (ADR-122
 * amendment 5); a value here would be one for both modes.
 */
export const FROM_MAE_SHEET: readonly string[] = [
  "--floors-halo",
  "--floors-link-rest-opacity",
  "--floors-region-group",
  "--floors-region-opacity",
  "--floors-region-place",
  "--floors-region-rack",
  "--floors-region-room",
];

export const FLOORS_THEME: Readonly<Record<string, string>> = {
  "--floors-background": "var(--fondo)",
  "--floors-ink": "var(--texto)",
  "--floors-accent": "var(--tertiary)",
  "--floors-neighbour": "var(--secondary)",
  "--floors-slab": "var(--panel)",
  "--floors-rim": "var(--apagado)",
  "--floors-text": "var(--texto)",
  "--floors-panel": "var(--fondo)",
  "--floors-link-rest": "var(--texto)",
  "--floors-link-selected": "var(--tertiary)",
  // El de aviso, no el de error: --error y --aviso-failure no llegan a 3:1 sobre la losa en ayu claro
  // (2,56) ni en sourcerer oscuro (2,77). El conflicto también se dice con palabras (strings.conflict).
  "--floors-conflict": "var(--aviso-warning)",
};

/** What changes the palette on <html> (vendor/mae-sitio/palette.css): the mode, the palette, its accent. */
export const THEME_ATTRIBUTES: readonly string[] = ["data-mode", "data-theme", "data-emphasis"];

/**
 * What hovering an entry marks in the 3D view (its highlight), sorted: for an element, itself and what
 * its links and port links reach; for a document, the elements it covers or links to; for an aspect,
 * the elements it is about. Only elements of the map.
 */
export function hoverTargets(m: ModuleModel, id: string): string[] {
  const nodes = new Set(m.nodes.map((n) => n.id));
  const out = new Set<string>([id]);
  for (const l of m.links) {
    if (l.from === id) out.add(l.to);
    if (l.to === id) out.add(l.from);
  }
  for (const l of m.port_links) {
    if (l.a.node === id) out.add(l.b.node);
    if (l.b.node === id) out.add(l.a.node);
  }
  for (const t of m.tie_links) if (t.src === id) out.add(t.dst);
  for (const a of m.aspects) if (a.id === id) a.about.forEach((x) => out.add(x));
  return [...out].filter((x) => nodes.has(x)).sort();
}

/** The entries of our lists (documents and aspects) tied to the selection: what covers it, links to it or is about it. */
export function tiedEntries(m: ModuleModel, selected: string | null): Set<string> {
  const out = new Set<string>();
  if (selected === null) return out;
  for (const t of m.tie_links) if (t.dst === selected) out.add(t.src);
  for (const a of m.aspects) if (a.about.includes(selected)) out.add(a.id);
  return out;
}

/** «Estás aquí»: on the selection when it is an element of the map; on nothing otherwise. */
export function hereFor(model: FloorModel, selected: string | null): string[] | null {
  return selected !== null && model.nodes.some((n) => n.id === selected) ? [selected] : null;
}

/** The pin's switch is hidden while there is nothing to pin (hereFor gives null): it would do nothing. */
export function hereToggleHidden(model: FloorModel, selected: string | null): boolean {
  return hereFor(model, selected) === null;
}

/** The 3D module's words (its `strings`), from our catalogue. */
export function floorsStrings(t: FloorsText): StackStrings {
  return {
    canvas: t.canvas,
    hint: t.hint,
    reset: t.reset,
    elements: t.elements,
    conflict: t.conflict,
    showDevices: t.showDevices,
    showMembers: t.showMembers,
    showFaceplate: t.showFaceplate,
    closeFaceplate: t.closeFaceplate,
  };
}

const pageFrom = (p: { kb: string; node_id: string } | undefined): ModelPage | undefined =>
  p === undefined ? undefined : { kb: p.kb, nodeId: p.node_id };

/** An element of the map as a list names it: its label and, if it has one, its page. */
export interface NamedNode {
  id: string;
  label: string;
  page?: ModelPage;
}

function namer(m: ModuleModel): (id: string) => NamedNode {
  const byId = new Map(m.nodes.map((n) => [n.id, n]));
  return (id) => {
    const n = byId.get(id);
    const page = pageFrom(n?.page);
    return { id, label: n?.label ?? id, ...(page ? { page } : {}) };
  };
}

/**
 * One entry of the nested list (the phone's, and a browser's without WebGL): a region of the scene
 * with what it holds, or an element. Containment is nesting, never a link (ADR-122, B3).
 */
export interface OutlineEntry extends NamedNode {
  role: "region" | "group" | "unplaced" | "element";
  /** A group's place, root first, without the element it is named after (on a floor below). */
  where: string[];
  children: OutlineEntry[];
}

export interface OutlineFloor {
  id: string;
  label: string;
  entries: OutlineEntry[];
}

/** MAE's 3D module (vendor/mae-floors-v2), as loaded. */
type StackModule = typeof import("../../vendor/mae-floors-v2/floors.js");

/**
 * The map as the scene draws it: MAE's default fold (ADR-122 amendment 5, its DEFAULT_MERGE: the data
 * link floor into the network floor, each VLAN a region around the subnet it holds), applied once, here,
 * so that the counts, the rail, the nested list and the scene name the same floors (the
 * two floors held nearly the same things twice). The scene is then mounted with `merge: null`. What
 * MAE's parse does not keep (the map's type and facet, its crossing relations, each node's facets) stays
 * as read. A map without both floors comes back as MAE reads it; a folded one, unchanged.
 */
export function foldedModel(
  mod: Pick<StackModule, "parseModel" | "mergeLayers" | "DEFAULT_MERGE" | "ModelError">,
  raw: unknown,
): Record<string, unknown> {
  let parsed: ModuleModel;
  try {
    parsed = mod.parseModel(raw);
  } catch (e) {
    throw e instanceof mod.ModelError ? new InvalidFloorModel(e.message) : e;
  }
  return {
    ...(raw as Record<string, unknown>),
    ...(mod.mergeLayers(parsed, mod.DEFAULT_MERGE) as unknown as Record<string, unknown>),
  };
}

/**
 * The scene's groups as a nested list (MAE's groupTree, the same the scene packs): per floor, from the
 * top one down as they are stacked, each region with its regions and then its elements, each in the
 * tree's order; what has no place, last, by kind. An unplaced bucket's label is its kind.
 */
export function floorOutline(m: ModuleModel, trees: readonly FloorTree[]): OutlineFloor[] {
  const named = namer(m);
  const element = (id: string): OutlineEntry => ({
    ...named(id),
    role: "element",
    where: [],
    children: [],
  });
  const region = (r: TreeRegion): OutlineEntry => {
    const children = [...r.children.map(region), ...r.members.map(element)];
    if (r.role === "unplaced")
      return { id: r.id, label: r.label, role: "unplaced", where: [], children };
    return {
      ...named(r.id),
      role: r.role,
      where: r.role === "group" ? r.path.slice(0, -1).map((s) => s.label) : [],
      children,
    };
  };
  const labels = new Map(m.floors.map((f) => [f.id, f.label]));
  return [...trees].reverse().map((t) => ({
    id: t.floor,
    label: labels.get(t.floor) ?? t.floor,
    entries: [...t.regions, ...t.unplaced].map(region),
  }));
}

/** One cell of a port row's further columns: text, or the elements a link-valued cell names. */
export interface PortAttr {
  name: string;
  value: string | NamedNode[];
}

/** A row of a device's port table, as the side panel lists it. */
export interface PortRowView {
  port: string;
  /** What the row says it is connected to (several for a shared port); none when unspecified. */
  peers: NamedNode[];
  peerPort?: string;
  attrs: PortAttr[];
  /** Two tables disagree about this port (port_conflicts): the scene draws none of its claims. */
  conflict: boolean;
  /** Nothing touches it (MAE's inspectPorts: no peer, no link, no conflict): folded under the table. */
  unused: boolean;
}

/** The ends (node and port) a conflict's claim names, read defensively: the model doesn't type them. */
function claimEnds(claim: unknown): [string, string][] {
  if (typeof claim !== "object" || claim === null) return [];
  const out: [string, string][] = [];
  for (const side of ["a", "b"]) {
    const e = (claim as Record<string, unknown>)[side];
    if (typeof e !== "object" || e === null) continue;
    const { node, port } = e as Record<string, unknown>;
    if (typeof node === "string" && typeof port === "string") out.push([node, port]);
  }
  return out;
}

/**
 * The selected device's ports (model.ports), in table order, used or not: each with what it connects
 * to (a link to that element's page) and the port on its side, its other columns, whether two
 * tables disagree about it, and whether nothing touches it (`unused`, as MAE's inspector says: it
 * passes as `inspect`, from the module, loaded lazily). A row is in conflict when the conflict is
 * about it or one of its claims names it. Empty for an element without a table.
 */
export function portTable(
  m: ModuleModel,
  node: string,
  inspect: (m: ModuleModel, node: string) => InspectedPorts,
): PortRowView[] {
  const named = namer(m);
  const key = (n: string, p: string) => JSON.stringify([n, p]);
  const conflicted = new Set<string>();
  for (const c of m.port_conflicts) {
    conflicted.add(key(c.node, c.port));
    for (const claim of c.claims) for (const [n, p] of claimEnds(claim)) conflicted.add(key(n, p));
  }
  const unused = new Set(inspect(m, node).unused.map((u) => u.row.port));
  return (m.ports[node] ?? []).map((r) => ({
    port: r.port,
    peers: (r.peer ?? []).map(named),
    ...(r.peer_port === undefined ? {} : { peerPort: r.peer_port }),
    attrs: Object.entries(r.attrs ?? {}).map(([name, v]) => ({
      name,
      value: typeof v === "string" ? v : v.map(named),
    })),
    conflict: conflicted.has(key(node, r.port)),
    unused: unused.has(r.port),
  }));
}

/** Whether a node has a faceplate to draw (MAE's faceplate(): a port table, or a patch panel's positions). */
export function hasFaceplate(f: {
  grids: readonly unknown[];
  logical: readonly unknown[];
}): boolean {
  return f.grids.length > 0 || f.logical.length > 0;
}

/** The nodes (and patch panels) along a picked port's path, once each, in path order: lit in the view. */
export function pathNodes(pick: FaceplatePick): string[] {
  return [...new Set(pick.path.map((s) => ("node" in s ? s.node : s.panel)))];
}

/** What webgl2Available asks a canvas: a WebGL2 context, and how to let it go. */
interface ProbeCanvas {
  getContext(type: "webgl2"): {
    getExtension(name: "WEBGL_lose_context"): { loseContext(): void } | null;
  } | null;
}

/**
 * Whether this browser gives a WebGL2 context (three.js, in MAE's 3D view, needs one): asked once of a
 * canvas of its own and let go at once. Without it, the nested list is shown straight away, without
 * mounting the 3D view: three.js would log its failure as console errors before the view throws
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

/**
 * MAE's 3D module (three.js, ~550 kB): loaded the first time the floors view opens, once. The phone
 * and a browser without WebGL load it too, for its groupTree (the same groups as the scene).
 */
let stackModule: Promise<typeof import("../../vendor/mae-floors-v2/floors.js")> | undefined;
const loadStack = () => (stackModule ??= import("../../vendor/mae-floors-v2/floors.js"));

/**
 * Mounts the floors view in `root` (the t-plantas template). `nodeHref` gives the editor link of a
 * KB page. Wide, MAE's 3D view (vendor/mae-floors-v2) with our controls around it (Web Awesome:
 * src/componentes/web-awesome.ts): «Reset view» and the «you are here» switch, the documents and
 * aspects, and the rail with what the selection is tied to and, for a device, its ports. On a phone
 * or without WebGL, the scene's groups as a nested list (MAE's groupTree).
 */
export function mountFloorsView(
  root: ParentNode,
  client: Pick<ClientePestana, "leer">,
  nodeHref: (page: ModelPage) => string,
  /** The id of the KB's map page (agreed with MAE), or null to ask MAE for its derived map. */
  locateModel: () => Promise<string | null>,
  /** MAE's derived map, when the KB has no map page (requestDerivedModel, for this KB). */
  deriveModel: () => Promise<unknown>,
  /**
   * Corre lo que lee una sola vez, cuando se sabe si hay sesión con MAE, y lo dice (sesion-lista.ts,
   * SessionGate.settled); devuelve con qué cancelarlo al cerrar la vista.
   */
  whenSettled: (read: (session: boolean) => void) => () => void,
  /** A KB's title, if known and meaningful (titulo-kb.ts); never its identifier. */
  kbTitle: (kb: string) => string | undefined = () => undefined,
  /** When this KB has no map: finding the one that has it (FloorsElsewhere). */
  elsewhere?: FloorsElsewhere,
  /** Wide enough for the 3D view (MAE's module); narrower, the nested list. */
  wide: MediaQueryList = matchMedia("(min-width: 761px)"),
  /** The view's texts, in the interface language. */
  text: FloorsText = FLOORS_TEXT[uiLanguage()],
): () => void {
  const status = root.querySelector<HTMLElement>("#plantas-estado");
  const outlineBox = root.querySelector<HTMLElement>("#plantas-arbol");
  if (!status || !outlineBox) return () => undefined;
  let alive = true;
  let model: FloorModel | undefined;
  /** The same model as MAE's module reads it (typed, with its ports), once the module is loaded. */
  let moduleModel: ModuleModel | undefined;
  /** MAE's module itself, once loaded: its inspector reads the ports for the rail. */
  let stackMod: Awaited<ReturnType<typeof loadStack>> | undefined;
  const flat = root.querySelector<HTMLElement>("#plantas-2d");
  const wideBox = root.querySelector<HTMLElement>("#plantas-ancho");
  const stage = root.querySelector<HTMLElement>("#plantas-3d");
  const rail = root.querySelector<HTMLElement>("#plantas-rail");
  const groupsBox = root.querySelector<HTMLElement>("#plantas-grupos");
  const unanchoredBox = root.querySelector<HTMLElement>("#plantas-sin-sitio");
  const hiddenBox = root.querySelector<HTMLElement>("#plantas-oculto");
  const controls = root.querySelector<HTMLElement>("#plantas-mandos");
  const resetButton = root.querySelector<HTMLElement>("#plantas-reiniciar");
  const hereButton = root.querySelector<HTMLElement>("#plantas-aqui");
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
  stage?.setAttribute("aria-label", text.stageLabel);
  groupsBox?.setAttribute("aria-label", text.groupsLabel);
  controls?.setAttribute("aria-label", text.controlsLabel);
  if (resetButton) resetButton.textContent = text.reset;
  let view: StackHandle | undefined;
  /** The device whose faceplate the view says is open (onFaceplate), drawn in the rail; or null. */
  let faceplateOpen: string | null = null;
  let faceplateHandle: FaceplateHandle | undefined;
  /** The nodes on the path through the port picked on the faceplate, lit in the view; or null. */
  let pathLit: string[] | null = null;
  let selected: string | null = null;
  /** The pin's switch: on until the reader turns it off (for this page). */
  let hereOn = true;
  /** Each mount, numbered: a module that arrives after the view changed mounts nothing. */
  let generation = 0;
  const storage = storageOrNone(() => localStorage);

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

  /** The documents tied to a node (the nested list): what covers it and, fainter, what only links here. */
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

  /** Selects in the 3D view; it calls onSelect back. */
  const select = (id: string | null): void => {
    view?.select(id);
  };
  /** Hovering an entry marks, in the 3D view, what it is tied to; leaving, nothing. */
  const highlight = (id: string | null) => {
    // Al dejar una entrada, vuelve lo que estaba marcado: la ruta del puerto elegido en el panel frontal.
    view?.highlight(id === null || !moduleModel ? pathLit : hoverTargets(moduleModel, id));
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

  /**
   * A device's ports, as a table: each peer, a link to its page; a row two tables disagree about,
   * flagged. The ones nothing touches, folded under it («16 sin usar»), in a table of their own.
   */
  const portsSection = (rows: readonly PortRowView[]): HTMLElement => {
    const section = document.createElement("section");
    section.className = "plantas-puertos";
    const h3 = document.createElement("h3");
    h3.id = "plantas-puertos-titulo";
    h3.textContent = text.ports;
    section.append(h3);
    const used = rows.filter((r) => !r.unused);
    const unused = rows.filter((r) => r.unused);
    if (used.length > 0) section.append(portsTable(used, h3.id));
    if (unused.length > 0) {
      const fold = document.createElement("details");
      fold.className = "plantas-sin-usar";
      const summary = document.createElement("summary");
      summary.id = "plantas-sin-usar-titulo";
      summary.textContent = text.portsUnused(unused.length);
      fold.append(summary, portsTable(unused, summary.id));
      section.append(fold);
    }
    return section;
  };

  /** One table of port rows, named by the heading `labelledBy`. */
  const portsTable = (rows: readonly PortRowView[], labelledBy: string): HTMLTableElement => {
    const table = document.createElement("table");
    table.setAttribute("aria-labelledby", labelledBy);
    const head = document.createElement("tr");
    const c = text.portColumns;
    for (const col of [c.port, c.peer, c.peerPort, c.other]) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = col;
      head.append(th);
    }
    const thead = document.createElement("thead");
    thead.append(head);
    const tbody = document.createElement("tbody");
    const names = (list: readonly NamedNode[]): Node[] =>
      list.flatMap((n, i) => [
        ...(i > 0 ? [document.createTextNode(", ")] : []),
        labelled(n.label, n.page),
      ]);
    for (const r of rows) {
      const tr = document.createElement("tr");
      tr.dataset["port"] = r.port;
      const port = document.createElement("th");
      port.scope = "row";
      port.textContent = r.port;
      if (r.conflict) {
        tr.dataset["conflict"] = "";
        const flag = document.createElement("span");
        flag.className = "plantas-puerto-conflicto";
        flag.textContent = text.portConflict;
        port.append(flag);
      }
      const peer = document.createElement("td");
      peer.append(...names(r.peers));
      const peerPort = document.createElement("td");
      peerPort.textContent = r.peerPort ?? "";
      const other = document.createElement("td");
      other.append(
        ...r.attrs.flatMap((a, i) => [
          ...(i > 0 ? [document.createTextNode("; ")] : []),
          document.createTextNode(`${a.name}: `),
          ...(typeof a.value === "string" ? [document.createTextNode(a.value)] : names(a.value)),
        ]),
      );
      tr.append(port, peer, peerPort, other);
      tbody.append(tr);
    }
    table.append(thead, tbody);
    return table;
  };

  /**
   * The rail's zoom button, while the selection can't be clicked where it is drawn: a region drawn
   * as a count («Show what it holds»), an element hidden in one («Zoom in to it»), or a rack whose
   * devices are too thin («Show its devices»). Hidden otherwise. Its words follow the camera.
   */
  let devicesButton: HTMLButtonElement | undefined;
  /** What the zoom button does now, with its words; null hides it. */
  let zoomNow: { words: string; act: () => void } | null = null;
  const paintDevicesButton = () => {
    if (!devicesButton) return;
    zoomNow = selected === null || !view ? null : zoomFor(selected, view);
    devicesButton.hidden = zoomNow === null;
    if (zoomNow !== null) devicesButton.textContent = zoomNow.words;
  };
  /**
   * The zoom button for the selection, from what the view says the reader can see of it (an id can be
   * drawn on more than one floor: a rack's node, and its group, ADR-122 B3).
   */
  const zoomFor = (id: string, v: StackHandle): { words: string; act: () => void } | null => {
    const centre = () => {
      v.centreOn(id);
    };
    const folded = v.collapsed(id);
    // Su propia región, un recuento, y nada de él a la vista: centreOn acerca hasta abrirla.
    if (folded === "self") return { words: text.showMembersButton, act: centre };
    // Un armario a la vista con sus equipos aún finos.
    if (v.thinIn(id)) return { words: text.showDevicesButton, act: centre };
    // Todo él, escondido en recuentos.
    if (folded === "inside") return { words: text.showItButton, act: centre };
    // Se ve, pero quizá solo como el recuento de su grupo (collapsed() cuenta ese recuento como visto,
    // porque lo nombra): ese, por su planta y su clave, se abre con openRegion.
    for (const e of stage?.querySelectorAll<HTMLElement>(".mae-floors3d-region") ?? []) {
      const { id: de, floor, region } = e.dataset;
      if (de !== id || floor === undefined || region === undefined || e.hidden) continue;
      if (v.regionFolded(floor, region) === "self")
        return {
          words: text.showMembersButton,
          act: () => {
            v.openRegion(floor, region);
          },
        };
    }
    return null;
  };

  /**
   * A device's faceplate in the rail (MAE's renderFaceplate; the view in faceplate: "host" draws none):
   * while closed, a button that opens it (the view says so by onFaceplate); open, its grids, its key
   * and the path through a picked port, lit in the view; and a button that closes it.
   */
  const faceplateSection = (id: string): HTMLElement => {
    if (faceplateOpen !== id || !moduleModel || !stackMod) {
      const open = document.createElement("button");
      open.type = "button";
      open.className = "plantas-abrir-panel";
      open.textContent = text.showFaceplateButton;
      open.addEventListener("click", () => {
        view?.faceplate(id);
      });
      return open;
    }
    const section = document.createElement("section");
    section.className = "plantas-panel-frontal";
    const h3 = document.createElement("h3");
    h3.id = "plantas-panel-frontal-titulo";
    h3.textContent = text.faceplateTitle;
    section.setAttribute("aria-labelledby", h3.id);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "plantas-cerrar-panel";
    close.textContent = text.closeFaceplate;
    close.addEventListener("click", () => {
      view?.faceplate(null);
    });
    const box = document.createElement("div");
    // Los colores del panel, los de la vista (FLOORS_THEME): fuera de ella, la hoja del módulo caería
    // en sus valores por omisión (claros).
    for (const [k, v] of Object.entries(FLOORS_THEME)) section.style.setProperty(k, v);
    section.append(h3, close, box);
    faceplateHandle = stackMod.renderFaceplate(box, moduleModel, id, {
      locale: lang,
      strings: text.faceplate,
      // Sus títulos (chasis, miembros, módulos, posiciones), bajo nuestro h3 (WCAG 1.3.1).
      headingLevel: 4,
      onPick: (pick) => {
        pathLit = pick === null ? null : pathNodes(pick);
        view?.highlight(pathLit);
      },
    });
    return section;
  };

  /** The rail beside the 3D view: the selection, its page, its ports and what it is tied to. */
  const paintRail = (id: string | null) => {
    if (!rail || !model) return;
    faceplateHandle?.destroy();
    faceplateHandle = undefined;
    const summary = selectionSummary(model, id);
    if (!summary) {
      devicesButton = undefined;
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
    // Lo elegido que aún no se puede pulsar donde se pinta (un recuento, lo escondido en uno, o un
    // armario de equipos demasiado finos): el botón acerca hasta que se pueda; con el teclado, es el
    // único camino (el doble clic, no).
    if (summary.kind === "node" && id !== null) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "plantas-ver-equipos";
      b.addEventListener("click", () => {
        zoomNow?.act();
        // El botón se esconde al acercar (onCamera): el foco pasa a la escena, donde siguen las teclas.
        stage?.querySelector<HTMLElement>("canvas.mae-floors3d-canvas")?.focus();
      });
      devicesButton = b;
      paintDevicesButton();
      parts.push(b);
    } else devicesButton = undefined;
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
    const ports =
      id !== null && moduleModel && stackMod
        ? portTable(moduleModel, id, stackMod.inspectPorts)
        : [];
    // El panel frontal: el de un equipo con tabla de puertos, o el de un panel de parcheo (sus posiciones).
    if (id !== null && moduleModel && stackMod && hasFaceplate(stackMod.faceplate(moduleModel, id)))
      parts.push(faceplateSection(id));
    if (ports.length > 0) parts.push(portsSection(ports));
    rail.replaceChildren(...parts);
  };

  /** What the selection reaches, on our lists: the entry chosen, and the ones tied to it. */
  const markSelection = () => {
    const tied = moduleModel ? tiedEntries(moduleModel, selected) : new Set<string>();
    for (const b of groupsBox?.querySelectorAll<HTMLButtonElement>("button[data-id]") ?? []) {
      const id = b.dataset["id"] ?? "";
      b.setAttribute("aria-pressed", String(id === selected));
      b.toggleAttribute("data-tied", id !== selected && tied.has(id));
    }
  };

  /** The pin's switch: hidden with nothing to pin; its words say what pressing it does. */
  const paintHereButton = () => {
    if (!hereButton || !model) return;
    hereButton.hidden = hereToggleHidden(model, selected);
    hereButton.textContent = hereOn ? text.hereHide : text.hereShow;
    hereButton.dataset["on"] = String(hereOn);
  };

  const onSelect = (id: string | null) => {
    selected = id;
    paintRail(id);
    markSelection();
    paintHereButton();
    if (!view || !model) return;
    view.setHere(hereFor(model, id));
    // Lo marcado al pasar por una entrada se va: la entrada pudo irse con el rail repintado (sin «blur»);
    // y la ruta de un puerto elegido, con el panel frontal repintado.
    pathLit = null;
    view.highlight(null);
  };

  const toggleHere = () => {
    hereOn = !hereOn;
    view?.showHere(hereOn);
    paintHereButton();
  };
  const resetView = () => {
    view?.resetView();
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

  /**
   * The line under the status: where the map is when this KB has none (no_map_type), or which KB the
   * reader came from. With no_map_type: to the remembered KB at once; else, once the reader's other KBs
   * are known, each is asked for its map (findFloorsKb) and the first that has one is opened. If none
   * has, it is said, with the KBs that couldn't be asked as links.
   */
  const noteBox = root.querySelector<HTMLElement>("#plantas-otras");
  let others: readonly OtherKb[] | undefined;
  let noMap = false;
  let searching = false;
  let cameFrom: string | undefined;
  const labelOf = (kb: string) => others?.find((o) => o.kb === kb)?.label ?? kb;
  const note = (line: string, links: readonly OtherKb[] = []) => {
    if (!noteBox) return;
    const p = document.createElement("p");
    p.textContent = line;
    const items = links.map((o) => {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = elsewhere?.floorsHref(o.kb) ?? "";
      a.title = o.kb;
      // Aislado (bdi): un título de derecha a izquierda no descoloca lo de al lado.
      const label = document.createElement("bdi");
      label.textContent = o.label;
      a.append(label);
      li.append(a);
      return li;
    });
    const list = document.createElement("ul");
    list.append(...items);
    noteBox.replaceChildren(...(items.length === 0 ? [p] : [p, list]));
    noteBox.hidden = false;
  };
  const goTo = (kb: string) => {
    if (!elsewhere) return;
    leaveArrival(elsewhere.session, elsewhere.current, kb);
    elsewhere.go(kb);
  };
  const lookElsewhere = () => {
    if (!elsewhere || !noMap || searching || others === undefined) return;
    searching = true;
    // La recordada, solo si sigue entre las de quien lee (sin preguntarle: allí se comprueba).
    const remembered = rememberedFloorsKb(elsewhere.local);
    if (remembered !== undefined && others.some((o) => o.kb === remembered)) {
      goTo(remembered);
      return;
    }
    if (others.length === 0) {
      note(text.noOtherKbs);
      return;
    }
    note(text.searching);
    void findFloorsKb(others, elsewhere.probe, () => alive).then((r) => {
      if (r === undefined) return;
      if (r.kind === "found") {
        rememberFloorsKb(elsewhere.local, r.kb.kb);
        goTo(r.kb.kb);
        return;
      }
      if (r.unasked.length === 0) note(text.noneHasMap);
      else note(text.unasked, r.unasked);
    });
  };
  const paintCameFrom = () => {
    if (cameFrom !== undefined && !noMap) note(text.cameFrom(labelOf(cameFrom)));
  };
  const stopOthers =
    elsewhere?.otherKbs((kbs) => {
      others = kbs;
      paintCameFrom();
      lookElsewhere();
    }) ?? (() => undefined);
  if (elsewhere) cameFrom = takeArrival(elsewhere.session, elsewhere.current);

  /** Why the model can't be drawn, in the status line; with no_map_type, where the map is. */
  const sayRefusal = (e: unknown) => {
    status.textContent = floorsRefusal(e, text);
    const kind = e instanceof ErrorDeLectura ? e.kind : undefined;
    if (!elsewhere || (kind !== "no_map_type" && kind !== "not_member")) return;
    // Lo recordado ya no vale aquí: se olvida (y se busca otra vez desde aquí, si no hay mapa).
    if (rememberedFloorsKb(elsewhere.local) === elsewhere.current)
      rememberFloorsKb(elsewhere.local, undefined);
    if (kind !== "no_map_type") return;
    noMap = true;
    lookElsewhere();
  };

  /** The model can't be drawn: said in the status line, and nothing half-drawn. */
  const refuse = (e: unknown) => {
    sayRefusal(e);
    if (wideBox) wideBox.hidden = true;
    if (flat) flat.hidden = true;
  };

  /** One entry of the nested list: its name (a link to its page) and, nested, what it holds. */
  const outlineItem = (e: OutlineEntry): HTMLLIElement => {
    const li = document.createElement("li");
    li.dataset["role"] = e.role;
    li.dataset["id"] = e.id;
    const name =
      e.role === "unplaced"
        ? labelled(text.unplaced(e.label), undefined)
        : labelled(e.label, e.page);
    name.classList.add("plantas-arbol-nombre");
    li.append(name);
    if (e.where.length > 0) {
      const where = document.createElement("span");
      where.className = "plantas-arbol-donde";
      where.textContent = text.groupWhere(e.where.join(" › "));
      li.append(" ", where);
    }
    if (e.role === "element" && model) {
      // Sus documentos (el «rail»): lo que lo cubre y, más tenue, lo que solo enlaza aquí.
      const docs = railFor(model, e.id);
      if (docs.length > 0) li.append(documentList(docs));
    }
    if (e.children.length > 0) {
      const ul = document.createElement("ul");
      ul.append(...e.children.map(outlineItem));
      li.append(ul);
    }
    return li;
  };

  /** On a phone or without WebGL: the scene's groups, floor by floor, as nested lists. */
  const paintOutline = (outline: readonly OutlineFloor[]) => {
    outlineBox.replaceChildren(
      ...outline.map((f) => {
        const section = document.createElement("section");
        section.className = "plantas-planta";
        section.dataset["floor"] = f.id;
        const h = document.createElement("h2");
        h.textContent = f.label;
        const ul = document.createElement("ul");
        ul.className = "plantas-arbol";
        ul.setAttribute("aria-label", text.floorOutline(f.label));
        ul.append(...f.entries.map(outlineItem));
        section.append(h, ul);
        return section;
      }),
    );
  };

  /** The nested list in place of the scene. */
  const showOutline = (mod: Awaited<ReturnType<typeof loadStack>>, m: ModuleModel) => {
    if (!flat || !wideBox) return;
    paintOutline(floorOutline(m, mod.groupTree(m)));
    if (unanchoredBox) flat.append(unanchoredBox);
    wideBox.hidden = true;
    flat.hidden = false;
    if (stage) stage.dataset["vista"] = "lista";
  };

  /** MAE's view in 3D, with our controls; without WebGL after all, the nested list. */
  const mountStack = (mod: Awaited<ReturnType<typeof loadStack>>, m: ModuleModel) => {
    if (!model || !stage || !flat || !wideBox) return;
    // Lo que no tiene sitio, al lado, bajo los documentos.
    if (unanchoredBox) root.querySelector(".plantas-lado")?.append(unanchoredBox);
    // A la vista antes de montar: la vista en 3D mide su escena al montarse.
    wideBox.hidden = false;
    flat.hidden = true;
    const kb = model.kb;
    const camera = storedCamera(storage, kb);
    const options: StackOptions = {
      controls: "host",
      // Ya plegado (foldedModel, al leerlo): una vez, y el mismo para la lista, el rail y los recuentos.
      merge: null,
      theme: { ...FLOORS_THEME },
      locale: lang,
      strings: floorsStrings(text),
      here: null,
      showHere: hereOn,
      ...(camera === undefined ? {} : { camera }),
      onCamera: (c) => {
        storeCamera(storage, kb, c);
        paintDevicesButton();
      },
      onSelect,
      anchorFor,
      focusGraph: mountGraph,
      faceplate: "host",
      onFaceplate: (id) => {
        faceplateOpen = id;
        pathLit = null;
        view?.highlight(null);
        paintRail(selected);
      },
    };
    try {
      view = mod.mount(stage, model.raw, options);
    } catch (e) {
      if (e instanceof mod.FloorsWebGLUnavailable) {
        showOutline(mod, m);
        return;
      }
      throw e;
    }
    stage.dataset["vista"] = "3d";
    selected = null;
    paintGroups();
    onSelect(null);
  };

  const unmount = () => {
    generation++;
    view?.destroy();
    view = undefined;
    if (stage) delete stage.dataset["vista"];
  };

  /** 3D on a wide screen with WebGL (MAE's module); otherwise the nested list. Switches with the width. */
  const applyMode = () => {
    if (!model || !flat || !wideBox || !stage) return;
    unmount();
    const mine = generation;
    const show3d = wide.matches && webgl2Available();
    loadStack().then(
      (mod) => {
        if (!alive || mine !== generation || !model) return;
        // Lo que falle al montarla (un error del módulo que no es el de sin WebGL), dicho como cualquier
        // negativa, sin dejar la escena vacía ni un rechazo sin atender.
        try {
          let m: ModuleModel;
          try {
            m = mod.parseModel(model.raw);
          } catch (e) {
            throw e instanceof mod.ModelError ? new InvalidFloorModel(e.message) : e;
          }
          moduleModel = m;
          stackMod = mod;
          if (show3d) mountStack(mod, m);
          else showOutline(mod, m);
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
    view?.setTheme();
  };
  const themeWatch = new MutationObserver(retheme);
  themeWatch.observe(document.documentElement, {
    attributes: true,
    attributeFilter: [...THEME_ATTRIBUTES],
  });
  const systemDark = matchMedia("(prefers-color-scheme: dark)");

  status.textContent = text.reading;
  const cancelRead = whenSettled((session) => {
    locateModel()
      .then((node) => readFloorModel(session ? client : null, node, deriveModel))
      // Nuestro contrato primero (sus negativas, las nuestras); después, plegado como lo dibuja la escena.
      .then((raw) => {
        parseFloorModel(raw);
        return loadStack().then((mod) => foldedModel(mod, raw));
      })
      .then(
        (raw) => {
          if (!alive) return;
          try {
            model = parseFloorModel(raw);
          } catch (e) {
            status.textContent = floorsRefusal(e, text);
            return;
          }
          if (model.floors.length === 0) {
            status.textContent = text.noFloors;
            return;
          }
          status.textContent = text.counts(model.floors.length, model.nodes.length);
          if (elsewhere) rememberFloorsKb(elsewhere.local, elsewhere.current);
          paintCameFrom();
          paintUnanchored();
          paintHidden();
          applyMode();
        },
        (e: unknown) => {
          if (alive) sayRefusal(e);
        },
      );
  });
  hereButton?.addEventListener("click", toggleHere);
  resetButton?.addEventListener("click", resetView);
  wideBox?.addEventListener("keydown", onKey);
  wide.addEventListener("change", applyMode);
  systemDark.addEventListener("change", retheme);
  return () => {
    alive = false;
    cancelRead();
    stopOthers();
    unmount();
    themeWatch.disconnect();
    systemDark.removeEventListener("change", retheme);
    wide.removeEventListener("change", applyMode);
    hereButton?.removeEventListener("click", toggleHere);
    resetButton?.removeEventListener("click", resetView);
    wideBox?.removeEventListener("keydown", onKey);
  };
}
