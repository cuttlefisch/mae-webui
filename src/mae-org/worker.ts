// SPDX-License-Identifier: GPL-3.0-or-later
// Worker de mae-org: compone (vista previa), resalta y da el formato fuera del hilo de la interfaz (ADR-0003).
// mae-org se carga una vez, con su huella comprobada, en la primera petición.
import wasmUrl from "../../vendor/mae-org/mae_org_wasm.wasm?url";
import { cargarMaeOrg, HuellaIncorrecta } from "./cargar";
import { componer } from "./componer";
import { formato } from "./formato";
import type { Peticion, Respuesta } from "./protocolo";
import { resaltar, ResaltadoPorSeccion } from "./resaltado";

let maeOrg: ReturnType<typeof cargarMaeOrg> | undefined;

function cargar(): ReturnType<typeof cargarMaeOrg> {
  maeOrg ??= fetch(wasmUrl)
    .then(async (r) => {
      if (!r.ok) throw new Error(`no se pudo descargar el WASM de mae-org (${String(r.status)})`);
      return cargarMaeOrg(await r.arrayBuffer());
    })
    .catch((e: unknown) => {
      // Un fallo de red es pasajero: la siguiente petición vuelve a intentarlo. Una huella incorrecta
      // no: el fichero servido no es el fijado y reintentar no lo arregla.
      if (!(e instanceof HuellaIncorrecta)) maeOrg = undefined;
      throw e;
    });
  return maeOrg;
}

// El resaltado por sección de cada documento abierto: guarda las secciones de su último
// análisis. Como mucho unos pocos (una pestaña tiene uno; los que se cierran sin olvidar, el más
// viejo sale).
const documentos = new Map<string, ResaltadoPorSeccion>();
const MAX_DOCUMENTOS = 16;

function documento(m: Awaited<ReturnType<typeof cargarMaeOrg>>, id: string): ResaltadoPorSeccion {
  let d = documentos.get(id);
  if (!d) {
    d = new ResaltadoPorSeccion(m);
    documentos.set(id, d);
    if (documentos.size > MAX_DOCUMENTOS) {
      const viejo = documentos.keys().next().value;
      if (viejo !== undefined) documentos.delete(viejo);
    }
  }
  return d;
}

async function atender(p: Peticion): Promise<Respuesta> {
  try {
    const m = await cargar();
    switch (p.op) {
      case "componer":
        return { id: p.id, ok: true, resultado: componer(m, p.entrada) };
      case "resaltar":
        return { id: p.id, ok: true, resultado: resaltar(m, p.texto) };
      case "resaltarDocumento":
        return {
          id: p.id,
          ok: true,
          resultado: documento(m, p.documento).resaltar(p.texto, p.tocado ?? undefined),
        };
      case "olvidar":
        documentos.delete(p.documento);
        return { id: p.id, ok: true, resultado: null };
      case "formato":
        return { id: p.id, ok: true, resultado: formato(m, p.texto) };
    }
  } catch (e) {
    return {
      id: p.id,
      ok: false,
      error: e instanceof Error ? `${e.name}: ${e.message}` : String(e),
    };
  }
}

self.addEventListener("message", (evento: MessageEvent<Peticion>) => {
  void atender(evento.data).then((r) => {
    self.postMessage(r);
  });
});
