// SPDX-License-Identifier: GPL-3.0-or-later
// Qué rutas del lector llegan al demonio, y cómo. El servidor
// presenta al demonio el token de la persona: una ruta hecha a mano no puede llevar ese token a otra
// ruta del demonio, ni a otro sitio. Por eso:
// - la ruta en crudo se parte por «/» antes de descodificar nada, y solo valen dos formas,
//   kb/<kb-id>/<id> y kb/<kb-id>/tags/<etiqueta>, y la hoja de estilo, site-assets/palette-<hex>.css;
// - cada tramo se descodifica una vez (UTF-8 estricto) y tiene que caber en lo que acepta el demonio
//   (las mismas reglas que mae_site::address, MAE PR #978);
// - la petición al demonio se arma de nuevo, cada tramo codificado entero como uno solo, sobre el
//   origen de la configuración, y se comprueba antes de mandarla.
// Todo es puro: sin red, sin estado.

export type Ruta =
  | { readonly tipo: "pagina"; readonly kb: string; readonly id: string }
  | { readonly tipo: "etiqueta"; readonly kb: string; readonly etiqueta: string }
  | { readonly tipo: "hoja"; readonly nombre: string };

/** El kb-id que acepta el demonio. */
const KB_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** Lo que no puede llevar un id: controles, espacios de Unicode, los de dirección y U+FEFF. */
const FUERA_DE_ID = /[\p{Cc}\p{White_Space}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/u;
/** Los id que son rutas del demonio, no páginas. */
const RESERVADOS: ReadonlySet<string> = new Set(["tags", "index.json"]);
const ID_MAX_BYTES = 512;
/** La clase de las etiquetas de org, con las marcas que combinan; sin normalizar. */
const ETIQUETA = /^[\p{L}\p{M}\p{N}_@#%]{1,64}$/u;
/** La hoja de estilo del demonio, por su huella. */
const HOJA = /^palette-[0-9a-f]{16,64}\.css$/;
/** Un tramo en crudo: ASCII visible, sin «/» (el navegador codifica todo lo demás). */
const CRUDO = /^[\x21-\x2e\x30-\x7e]+$/;

/** Un tramo descodificado una vez, o null si no es UTF-8 válido (sustitutos sueltos incluidos). */
function descodificar(crudo: string): string | null {
  if (!CRUDO.test(crudo)) return null;
  try {
    return decodeURIComponent(crudo);
  } catch {
    return null;
  }
}

export function esKbId(kb: string): boolean {
  return KB_ID.test(kb);
}

export function esId(id: string): boolean {
  return (
    id !== "" &&
    !/^\.+$/.test(id) &&
    !RESERVADOS.has(id) &&
    Buffer.byteLength(id, "utf8") <= ID_MAX_BYTES &&
    !FUERA_DE_ID.test(id)
  );
}

export function esEtiqueta(t: string): boolean {
  return ETIQUETA.test(t);
}

/**
 * La ruta de una petición (su `req.url`), o null si no es ninguna de las que llegan al demonio. La
 * consulta se ignora: no se manda nunca.
 */
export function leerRuta(url: string): Ruta | null {
  const cruda = url.split("?")[0]?.split("#")[0] ?? "";
  const partes = cruda.split("/");
  // partes[0] es lo de antes de la primera «/»: tiene que estar vacío.
  if (partes[0] !== "") return null;
  if (partes.length === 3 && partes[1] === "site-assets") {
    const nombre = partes[2] ?? "";
    return HOJA.test(nombre) ? { tipo: "hoja", nombre } : null;
  }
  if (partes[1] !== "kb") return null;
  if (partes.length === 4) {
    const kb = descodificar(partes[2] ?? "");
    const id = descodificar(partes[3] ?? "");
    if (kb === null || id === null || !esKbId(kb) || !esId(id)) return null;
    return { tipo: "pagina", kb, id };
  }
  if (partes.length === 5 && partes[3] === "tags") {
    const kb = descodificar(partes[2] ?? "");
    const etiqueta = descodificar(partes[4] ?? "");
    if (kb === null || etiqueta === null || !esKbId(kb) || !esEtiqueta(etiqueta)) return null;
    return { tipo: "etiqueta", kb, etiqueta };
  }
  return null;
}

/** Los tramos de la ruta en el demonio, sin codificar. */
function tramos(r: Ruta): string[] {
  switch (r.tipo) {
    case "pagina":
      return ["kb", r.kb, r.id];
    case "etiqueta":
      return ["kb", r.kb, "tags", r.etiqueta];
    case "hoja":
      return ["site-assets", r.nombre];
  }
}

/**
 * La URL de `r` en el demonio de `origen` (un origen http o https de la configuración). Cada tramo va
 * codificado entero como uno solo; lanza si la URL que arma el analizador de URL no es exactamente esa
 * (un tramo «.» o «..», o cualquier normalización), porque entonces no se manda.
 */
export function urlAlDemonio(origen: URL, r: Ruta): URL {
  if (origen.protocol !== "http:" && origen.protocol !== "https:")
    throw new Error("el origen del demonio no es http ni https");
  const ruta = "/" + tramos(r).map(encodeURIComponent).join("/");
  const u = new URL(ruta, origen.origin);
  if (u.origin !== origen.origin || u.pathname !== ruta || u.search !== "" || u.hash !== "")
    throw new Error("la ruta al demonio no es la que se armó");
  for (const t of u.pathname.split("/").slice(1))
    if (t === "." || t === ".." || t === "") throw new Error("un tramo vacío o de puntos");
  return u;
}
