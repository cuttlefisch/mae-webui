// SPDX-License-Identifier: GPL-3.0-or-later
// Trusted Types en las páginas del editor (ADR-0017, enmienda del 2026-11-21: con la clave abierta en
// el SharedWorker, un script inyectado podría hacer firmar ediciones; lo que lo impide es la CSP con
// Trusted Types). La CSP del editor (src/servicio/bff/estaticos.ts, CSP_EDITOR) exige Trusted Types
// para todo sumidero de guion o de HTML y solo admite dos políticas, las de aquí:
//
// - «default»: la que el navegador aplica sola a un texto que llega a un sumidero. Solo deja pasar la
//   URL de un guion del mismo origen (los SharedWorker y los Worker del editor, que Vite escribe como
//   new SharedWorker(new URL(…, import.meta.url)) y no se pueden envolver); cualquier HTML o guion en
//   texto, no: lanza.
// - «mae-web-vista-previa»: el único HTML que se escribe, el del marco de la vista previa (lo que da
//   mae-org, saneado, en un marco con sandbox y su propia CSP: vista-previa.ts). Solo ese módulo la usa.
//
// Este módulo se importa el primero en cada página (app.ts y clave-pagina.ts): la política «default»
// tiene que existir antes del primer sumidero. Donde el navegador no tiene Trusted Types, la CSP no lo
// exige y esto no hace nada.

/** Las dos políticas que admite la CSP del editor, en su orden. */
export const POLITICAS = ["default", "mae-web-vista-previa"] as const;

/** Si `url` (relativa a `base`) es la de un guion de este mismo origen. */
export function guionDelMismoOrigen(url: string, base: string): boolean {
  let u: URL;
  let b: URL;
  try {
    u = new URL(url, base);
    b = new URL(base);
  } catch {
    return false;
  }
  return (u.protocol === "https:" || u.protocol === "http:") && u.origin === b.origin;
}

/** Lo que el editor usa de la API de Trusted Types (los tipos de TypeScript aún no la traen). */
interface FabricaTt {
  createPolicy(
    nombre: string,
    reglas: {
      createHTML?: (s: string) => string;
      createScript?: (s: string) => string;
      createScriptURL?: (s: string) => string;
    },
  ): {
    createHTML(s: string): unknown;
    createScriptURL(s: string): unknown;
  };
}

const tt = (globalThis as { trustedTypes?: FabricaTt }).trustedTypes;

class SumideroRechazado extends TypeError {
  override readonly name = "SumideroRechazado";
}

if (tt !== undefined) {
  tt.createPolicy("default", {
    createScriptURL: (s) => {
      if (!guionDelMismoOrigen(s, location.href))
        throw new SumideroRechazado("Trusted Types: un guion de otro origen no se carga");
      return s;
    },
    createHTML: () => {
      throw new SumideroRechazado("Trusted Types: HTML en texto, no (solo la vista previa)");
    },
    createScript: () => {
      throw new SumideroRechazado("Trusted Types: un guion en texto, no");
    },
  });
}

const vistaPrevia = tt?.createPolicy("mae-web-vista-previa", { createHTML: (s) => s });

/**
 * El HTML de la vista previa, como TrustedHTML donde hay Trusted Types (o el texto, donde no). Solo
 * para vista-previa.ts.
 */
export function htmlDeVistaPrevia(html: string): string {
  return (vistaPrevia?.createHTML(html) ?? html) as string;
}
