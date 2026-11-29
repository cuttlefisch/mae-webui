// SPDX-License-Identifier: GPL-3.0-or-later
// Las plantas de una KB (ADR-122 de MAE: el mapa de su sistema, por plantas): la vista lee el modelo
// (floor_model/1, un artefacto de la KB que se lee por la sesión del SharedWorker, con el permiso de la
// KB) y lo enseña. En pantalla ancha, el componente de MAE (la vista en 3D, de vendor/mae-sitio); en
// el teléfono, una planta a la vez, con sus elementos como enlaces a sus páginas. Todo con textContent.
//
// Lo que depende del contrato floor_model/1 está en parseFloorModel (se fija con el ejemplo de MAE).
import {
  ModelError,
  mount as mountFloors,
  type FloorsHandle,
} from "../../vendor/mae-floors/src/index.ts";
import type { ClientePestana } from "./pestana.ts";
import { ErrorDeLectura } from "./pestana.ts";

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
  if (!o) throw new InvalidFloorModel("sin plantas ni elementos");
  if (o["schema"] !== FLOOR_MODEL_SCHEMA)
    throw new InvalidFloorModel(
      `es de otra versión (${typeof o["schema"] === "string" ? o["schema"] : "sin versión"}; esta vista lee ${FLOOR_MODEL_SCHEMA})`,
    );
  const text = (v: unknown, what: string): string => {
    if (typeof v !== "string" || v === "") throw new InvalidFloorModel(what);
    return v;
  };
  const page = (v: unknown, what: string): ModelPage | undefined => {
    if (v === undefined) return undefined;
    const r = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
    return {
      kb: text(r["kb"], `${what}: la KB de su página`),
      nodeId: text(r["node_id"], `${what}: su página`),
    };
  };
  const kb = text(o["kb"], "sin la KB");
  if (!Array.isArray(o["floors"]) || !Array.isArray(o["nodes"]))
    throw new InvalidFloorModel("sin plantas ni elementos");
  const floors = (o["floors"] as unknown[])
    .map((f, i) => {
      const r = (f ?? {}) as Record<string, unknown>;
      const order = r["order"];
      if (typeof order !== "number" || !Number.isFinite(order))
        throw new InvalidFloorModel(`planta ${String(i)}: su orden`);
      return {
        id: text(r["id"], `planta ${String(i)}: id`),
        label: text(r["label"], `planta ${String(i)}: nombre`),
        order,
      };
    })
    .sort((a, b) => a.order - b.order);
  const ids = new Set(floors.map((f) => f.id));
  const nodes = (o["nodes"] as unknown[]).map((n, i) => {
    const r = (n ?? {}) as Record<string, unknown>;
    const floor = text(r["floor"], `elemento ${String(i)}: planta`);
    if (!ids.has(floor))
      throw new InvalidFloorModel(`elemento ${String(i)}: una planta que no está`);
    const p = page(r["page"], `elemento ${String(i)}`);
    return {
      id: text(r["id"], `elemento ${String(i)}: id`),
      kind: text(r["kind"], `elemento ${String(i)}: tipo`),
      label: text(r["label"], `elemento ${String(i)}: nombre`),
      floor,
      ...(p === undefined ? {} : { page: p }),
    };
  });
  const unanchored = (Array.isArray(o["unanchored"]) ? (o["unanchored"] as unknown[]) : []).map(
    (u, i) => {
      const r = (u ?? {}) as Record<string, unknown>;
      return {
        node: text(r["node"], `sin sitio ${String(i)}: elemento`),
        host: text(r["host"], `sin sitio ${String(i)}: dónde`),
      };
    },
  );
  return { kb, floors, nodes, unanchored, raw: o };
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

/**
 * The model from a kb/query.get answer for the map node (ADR-122 of MAE, for now: the node's body is a
 * single `#+begin_src json` block). A truncated body (body_truncated) is refused, never parsed: a
 * partial model would draw a wrong map. Exactly one json block; anything else is an error.
 */
export function modelFromNodeAnswer(raw: unknown): unknown {
  const o = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (o["body_truncated"] === true)
    throw new InvalidFloorModel("no cabe entero en la respuesta de MAE (body_truncated)");
  const body = o["body"];
  if (typeof body !== "string") throw new InvalidFloorModel("la página no trae su texto");
  const blocks = [
    ...body.matchAll(/^[ \t]*#\+begin_src[ \t]+json[^\n]*\n([\s\S]*?)^[ \t]*#\+end_src/gim),
  ];
  if (blocks.length !== 1)
    throw new InvalidFloorModel(
      blocks.length === 0
        ? "la página no tiene el bloque json del mapa"
        : "la página tiene más de un bloque json",
    );
  try {
    return JSON.parse(blocks[0]?.[1] ?? "") as unknown;
  } catch {
    throw new InvalidFloorModel("el json del mapa no se lee");
  }
}

/** What is said when the model cannot be read, by MAE's kind. */
const REFUSALS: Readonly<Record<string, string>> = {
  not_found: "Esta KB aún no tiene el mapa de sus plantas.",
  not_member: "No puedes leer esta KB.",
  published_view_only: "Solo ves la versión publicada: el mapa de las plantas es para quien edita.",
};

export function floorsRefusal(e: unknown): string {
  if (e instanceof ErrorDeLectura && e.kind !== undefined && REFUSALS[e.kind] !== undefined)
    return REFUSALS[e.kind] ?? "";
  if (e instanceof InvalidFloorModel)
    return `El mapa de las plantas no se puede leer (${e.message}).`;
  // Lo demás, con lo que dijo MAE (su kind, o su mensaje), para que el fallo se nombre solo.
  const detail =
    e instanceof ErrorDeLectura && e.kind !== undefined
      ? e.kind
      : e instanceof Error
        ? e.message
        : String(e);
  const said = detail.replace(/\s+/g, " ").trim().slice(0, 160);
  return `No se pudo leer el mapa de las plantas${said === "" ? "" : ` (${said})`}. Vuelve a cargar la página para probar otra vez.`;
}

/**
 * Mounts the floors view in `root` (the t-plantas template). `nodeHref` gives the editor link of a
 * KB page. On narrow screens (or until MAE's 3D module is there), one floor at a time.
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
  /** Wide enough for the 3D view (MAE's module); narrower, one floor at a time. */
  wide: MediaQueryList = matchMedia("(min-width: 761px)"),
): () => void {
  const status = root.querySelector<HTMLElement>("#plantas-estado");
  const picker = root.querySelector<HTMLSelectElement>("#plantas-planta");
  const list = root.querySelector<HTMLElement>("#plantas-elementos");
  if (!status || !picker || !list) return () => undefined;
  let alive = true;
  let model: FloorModel | undefined;
  const flat = root.querySelector<HTMLElement>("#plantas-2d");
  const wideBox = root.querySelector<HTMLElement>("#plantas-ancho");
  const stage = root.querySelector<HTMLElement>("#plantas-3d");
  const rail = root.querySelector<HTMLElement>("#plantas-rail");
  let view: FloorsHandle | undefined;

  /** The documents tied to a node (the rail): what covers it and, fainter, what only links here. */
  const documentList = (docs: readonly TiedDocument[]) => {
    const ul = document.createElement("ul");
    ul.className = "plantas-documentos";
    for (const d of docs) {
      const li = document.createElement("li");
      li.dataset["rel"] = d.rel;
      li.append(d.rel === "covers" ? "Lo cubre: " : "Enlaza aquí: ");
      if (d.page !== undefined) {
        const a = document.createElement("a");
        a.href = nodeHref(d.page);
        a.textContent = d.label;
        li.append(a);
      } else {
        li.append(d.label);
      }
      ul.append(li);
    }
    return ul;
  };

  /** The rail beside the 3D view: the selected node, its page, and the documents that cover it. */
  const paintRail = (id: string | null) => {
    if (!rail || !model) return;
    const node = id === null ? undefined : model.nodes.find((n) => n.id === id);
    if (!node) {
      const p = document.createElement("p");
      p.className = "clave-ayuda";
      p.textContent = "Elige un elemento para ver qué documentos lo cubren.";
      rail.replaceChildren(p);
      return;
    }
    const h = document.createElement("h2");
    if (node.page !== undefined) {
      const a = document.createElement("a");
      a.href = nodeHref(node.page);
      a.textContent = node.label;
      h.append(a);
    } else {
      h.textContent = node.label;
    }
    const docs = railFor(model, node.id);
    const none = document.createElement("p");
    none.className = "clave-ayuda";
    none.textContent = "Ningún documento lo cubre aún.";
    rail.replaceChildren(h, docs.length > 0 ? documentList(docs) : none);
  };

  /** 3D on a wide screen (MAE's module), one floor at a time on a narrow one; switches with the width. */
  const applyMode = () => {
    if (!model || !flat || !wideBox || !stage) return;
    view?.destroy();
    view = undefined;
    if (wide.matches) {
      try {
        view = mountFloors(stage, model.raw, { onSelect: paintRail });
      } catch (e) {
        if (!(e instanceof ModelError)) throw e;
        status.textContent = floorsRefusal(new InvalidFloorModel(e.message));
        wideBox.hidden = true;
        flat.hidden = true;
        return;
      }
      paintRail(null);
      wideBox.hidden = false;
      flat.hidden = true;
    } else {
      wideBox.hidden = true;
      flat.hidden = false;
    }
  };

  const paintFloor = () => {
    if (!model) return;
    const floor = picker.value;
    list.replaceChildren(
      ...model.nodes
        .filter((n) => n.floor === floor)
        .map((n) => {
          const li = document.createElement("li");
          if (n.page !== undefined) {
            const a = document.createElement("a");
            a.href = nodeHref(n.page);
            a.textContent = n.label;
            li.append(a);
          } else {
            li.textContent = n.label;
          }
          // Sus documentos (el «rail»): lo que lo cubre y, más tenue, lo que solo enlaza aquí.
          const docs = model ? railFor(model, n.id) : [];
          if (docs.length > 0) li.append(documentList(docs));
          return li;
        }),
    );
  };

  status.textContent = "Leyendo el mapa de las plantas…";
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
            status.textContent = floorsRefusal(e);
            return;
          }
          if (model.floors.length === 0) {
            status.textContent = "El mapa no tiene ninguna planta.";
            return;
          }
          picker.replaceChildren(
            ...model.floors.map((f) => {
              const o = document.createElement("option");
              o.value = f.id;
              o.textContent = f.label;
              return o;
            }),
          );
          picker.disabled = false;
          status.textContent = `${String(model.floors.length)} plantas, ${String(model.nodes.length)} elementos.`;
          paintFloor();
          applyMode();
        },
        (e: unknown) => {
          if (alive) status.textContent = floorsRefusal(e);
        },
      );
  });
  picker.addEventListener("change", paintFloor);
  wide.addEventListener("change", applyMode);
  return () => {
    alive = false;
    cancelRead();
    view?.destroy();
    wide.removeEventListener("change", applyMode);
    picker.removeEventListener("change", paintFloor);
  };
}
