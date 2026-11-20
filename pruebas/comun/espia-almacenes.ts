// SPDX-License-Identifier: GPL-3.0-or-later
// Un espía de los almacenes del navegador para las pruebas unitarias (Node): localStorage,
// sessionStorage, indexedDB, caches y cookieStore, en globalThis, apuntan quién los toca (leerlos ya
// cuenta). Lo usan las de la clave (clave.test.ts) y las de su vinculación en el SharedWorker
// (sesion-vinculacion.test.ts). En el navegador, el de pruebas/navegador/clave.spec.ts.

const NOMBRES = ["localStorage", "sessionStorage", "indexedDB", "caches", "cookieStore"] as const;

/** Pone los espías; `restaurar` deja globalThis como estaba. */
export function espiarAlmacenes(): { tocados: string[]; restaurar: () => void } {
  const tocados: string[] = [];
  const antes = new Map<string, PropertyDescriptor | undefined>();
  for (const n of NOMBRES) {
    antes.set(n, Object.getOwnPropertyDescriptor(globalThis, n));
    Object.defineProperty(globalThis, n, {
      configurable: true,
      get() {
        tocados.push(n);
        return new Proxy(
          {},
          {
            get(_t, k) {
              tocados.push(`${n}.${String(k)}`);
              return () => undefined;
            },
          },
        );
      },
    });
  }
  return {
    tocados,
    restaurar() {
      for (const n of NOMBRES) {
        const d = antes.get(n);
        if (d === undefined) Reflect.deleteProperty(globalThis, n);
        else Object.defineProperty(globalThis, n, d);
      }
    },
  };
}
