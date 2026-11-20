// SPDX-License-Identifier: GPL-3.0-or-later
// La entropía fija de las pruebas de la página de la clave (ADR-0017): la opción de prueba del cargador
// de mae-crypto (randomFill con dangerouslyReplaceEntropyForTests). SOLO para las pruebas: lo que se
// construye para producción no puede importar este módulo, ni llevar su marca
// (pruebas/unidad/construccion-clave.test.ts lo comprueba en el grafo de módulos y en lo construido).

/**
 * La marca de este módulo: va en lo que da `entropiaFija`, así que cualquier uso de él en lo
 * construido la lleva. No aparece en ningún otro sitio del repositorio.
 */
export const MARCA_ENTROPIA_DE_PRUEBA = "mae-web/entropia-de-prueba: nunca en produccion";

/** Una entropía fija: la semilla de la primera clave son sus primeros 32 bytes. */
export function entropiaFija(inicio: number) {
  let n = 0;
  const semilla = Uint8Array.from({ length: 32 }, (_, i) => (inicio + i * 7) & 0xff);
  const randomFill = (v: Uint8Array) => {
    for (let i = 0; i < v.length; i++) v[i] = (inicio + (n++ % 251) * 7) & 0xff;
  };
  return {
    marca: MARCA_ENTROPIA_DE_PRUEBA,
    semilla,
    randomFill,
    /** Las opciones de instantiate de mae-crypto con esta entropía. */
    opciones: { randomFill, dangerouslyReplaceEntropyForTests: true as const },
  };
}
