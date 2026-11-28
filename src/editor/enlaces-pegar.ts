// SPDX-License-Identifier: GPL-3.0-or-later
// Los enlaces al pegar y al soltar (las reglas a–g del equipo de desarrollo, 2026-11-27), sin el
// editor: qué es una dirección de una página de este sitio (y a qué id lleva), y dónde no cae nada. Lo
// usa enlaces-pegar-cm.ts; lo prueban las unitarias.
//
// - Una dirección de una página de este sitio (el lector, /kb/<kb>/<id>; el editor,
//   /_/editor/<kb>/nodo/<id>), y la de un encabezado con :ID: (#id-<uuid>), se pegan como [[id:…]]
//   (la regla e). Una de fuera, tal cual (org ya la lee como enlace).
// - Nada cae dentro de los [[…]] de otro enlace, de un cajón de propiedades ni en una línea de ancla
//   (:ID: o :CUSTOM_ID:) (la regla d).

/** El id de un nodo de MAE en una dirección: un UUID. */
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const RE_ANCLA = new RegExp(`^#(id|cid)-(${UUID})$`);

/**
 * A dónde lleva una dirección de este sitio: una página y, si la lleva, el ancla de un encabezado
 * (#id-<uuid>: un :ID:; #cid-<uuid>: un :CUSTOM_ID:, la forma de todos los de documentación).
 */
export interface Destino {
  pagina: string;
  ancla?: { tipo: "id" | "cid"; valor: string };
}

/**
 * A dónde lleva `texto` si es la dirección de una página (o de un encabezado) de este sitio y de esta
 * KB; si no, null. `origen`: el de la página; `kb`: la KB del editor. Una sola línea.
 */
export function destinoDeDireccion(texto: string, origen: string, kb: string): Destino | null {
  const t = texto.trim();
  if (t === "" || /\s/.test(t)) return null;
  let u: URL;
  try {
    u = new URL(t, origen);
  } catch {
    return null;
  }
  if (u.origin !== origen) return null;
  const kbCod = encodeURIComponent(kb);
  const ruta = new RegExp(`^/(?:kb/${kbCod}|_/editor/${kbCod}/nodo)/(${UUID})/?$`);
  const m = ruta.exec(u.pathname);
  if (m?.[1] === undefined) return null;
  const pagina = m[1].toLowerCase();
  const a = RE_ANCLA.exec(u.hash);
  return a?.[1] !== undefined && a[2] !== undefined
    ? { pagina, ancla: { tipo: a[1] as "id" | "cid", valor: a[2].toLowerCase() } }
    : { pagina };
}

/**
 * El destino de org de un enlace a `d`, en la forma que escribe el repositorio de documentación
 * (medida el 2026-11-28): una página, id:<página>; un encabezado con :ID:, id:<su uuid>; uno con
 * :CUSTOM_ID:, #<custom-id> si está en la misma página (`actual`) e id:<página>::#<custom-id> si no.
 */
export function destinoOrg(d: Destino, actual: string): string {
  if (d.ancla === undefined) return `id:${d.pagina}`;
  if (d.ancla.tipo === "id") return `id:${d.ancla.valor}`;
  return d.pagina === actual ? `#${d.ancla.valor}` : `id:${d.pagina}::#${d.ancla.valor}`;
}

/**
 * El texto de un encabezado con :CUSTOM_ID: `cid` en el texto org `doc`, o null: la línea de
 * asteriscos que va justo antes de su cajón.
 */
export function encabezadoDeCustomId(doc: string, cid: string): string | null {
  const lineas = doc.split("\n");
  const n = lineas.findIndex((l) =>
    new RegExp(`^[ \\t]*:CUSTOM_ID:[ \\t]+${cid}[ \\t]*$`, "i").test(l),
  );
  for (let i = n - 1; i >= 0 && n !== -1; i--) {
    const m = /^\*+\s+(?:(?:TODO|DONE)\s+)?(.*?)\s*(?::[\w@#%:]+:)?\s*$/.exec(lineas[i] ?? "");
    if (m) return m[1] ?? null;
    if (!/^[ \t]*:/.test(lineas[i] ?? "")) return null;
  }
  return null;
}

/**
 * El texto de un enlace pegado o soltado, solo con lo que quien edita ya puede leer (nunca un título
 * sacado de otro sitio: diría que existe una página que no puede ver, y cómo se llama):
 * 1. lo que tenía seleccionado (una línea);
 * 2. el texto del encabezado, si es de la misma página (su texto, `doc`);
 * 3. el título de la página, si está en su índice (`titulo`: lo que lee de la KB con sus permisos);
 * 4. si no, la dirección tal cual.
 */
export function textoPorOmision(
  d: Destino,
  o: {
    seleccion: string;
    actual: string;
    doc: string;
    titulo: (pagina: string) => string | undefined;
    direccion: string;
  },
): string {
  const sel = o.seleccion.trim();
  if (sel !== "" && !/[\r\n]/.test(sel)) return sel;
  if (d.ancla?.tipo === "cid" && d.pagina === o.actual) {
    const h = encabezadoDeCustomId(o.doc, d.ancla.valor);
    if (h !== null && h !== "") return h;
  }
  return o.titulo(d.pagina) ?? o.direccion.trim();
}

/** Por qué no cae algo en una posición (para decirlo), o null si cae. */
export type SitioProhibido = "dentro-de-un-enlace" | "en-un-cajon" | "en-una-ancla";

export const TEXTO_SITIO_PROHIBIDO: Readonly<Record<SitioProhibido, string>> = {
  "dentro-de-un-enlace": "Ahí no: dentro de otro enlace.",
  "en-un-cajon": "Ahí no: dentro de las propiedades (se cambian en el panel de la página).",
  "en-una-ancla": "Ahí no: en la línea del identificador de un encabezado.",
};

/**
 * Si `pos` (en el texto `doc`) es un sitio donde no cae nada: dentro de los [[…]] de un enlace (sin sus
 * bordes), entre :PROPERTIES: y :END: (sus líneas), o en una línea de :ID: o :CUSTOM_ID:.
 */
export function sitioProhibido(doc: string, pos: number): SitioProhibido | null {
  const iniLinea = doc.lastIndexOf("\n", pos - 1) + 1;
  const finLinea = doc.indexOf("\n", pos);
  const linea = doc.slice(iniLinea, finLinea === -1 ? doc.length : finLinea);
  if (/^[ \t]*:(?:ID|CUSTOM_ID):/i.test(linea)) return "en-una-ancla";
  // Los enlaces de la línea: [[…]] sin anidar, como los lee org.
  const col = pos - iniLinea;
  for (const m of linea.matchAll(/\[\[(?:[^\]\\]|\\.|\](?!\]))*\]\]/g)) {
    const desde = m.index;
    const hasta = desde + m[0].length;
    if (col > desde && col < hasta) return "dentro-de-un-enlace";
  }
  // Dentro de un cajón: de la línea de :PROPERTIES: a la de su :END:, las dos incluidas.
  const lineas = doc.slice(0, finLinea === -1 ? doc.length : finLinea).split("\n");
  for (let n = lineas.length - 1; n >= 0; n--) {
    const l = lineas[n] ?? "";
    // Un :END: antes que su :PROPERTIES: (mirando hacia atrás): el cajón ya se cerró, salvo que el
    // :END: sea la línea de la posición.
    if (/^[ \t]*:END:[ \t]*$/i.test(l) && n !== lineas.length - 1) return null;
    if (/^[ \t]*:PROPERTIES:[ \t]*$/i.test(l)) return "en-un-cajon";
    if (/^\*+\s/.test(l) && n !== lineas.length - 1) return null;
  }
  return null;
}
