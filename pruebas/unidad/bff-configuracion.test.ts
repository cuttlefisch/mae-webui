// SPDX-License-Identifier: GPL-3.0-or-later
// La configuración del servidor en producción (src/servicio/bff/configuracion.ts): del entorno y de
// ficheros a las opciones de crearServidor. Lo que falta o no vale se nombra (la variable) y no arranca;
// el secreto, solo de un fichero, y nunca en un mensaje ni en el registro.
import { randomBytes } from "node:crypto";
import fc from "fast-check";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CA_EXTRA,
  CA_MAX,
  ConfiguracionInvalida,
  leerConfiguracion,
  leerConTope,
  resumen,
  SECRETO_MAX,
  SECRETO_MIN,
  TLS_APAGADO,
  TOPES,
  VARIABLES,
  type LeerFichero,
} from "../../src/servicio/bff/configuracion.ts";
import { TODAS } from "../../src/servicio/bff/pasarela.ts";
import { crearServidor } from "../../src/servicio/bff/servidor.ts";

// Al azar en cada pasada (32 caracteres de base64url, visibles): un literal con forma de secreto
// lo marca gitleaks.
const SECRETO = randomBytes(24).toString("base64url");
const RUTA_SECRETO = "/run/secretos/cliente-oidc";
const RUTA_CA = "/run/ca/demonio.pem";
const PEM = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";

/** Un sistema de ficheros de mentira: ruta → contenido; otra ruta, ENOENT. Respeta el tope. */
function ficheros(f: Record<string, string | Buffer>): LeerFichero {
  return (ruta, max) => {
    const c = f[ruta];
    if (c === undefined)
      throw Object.assign(new Error(`ENOENT: no such file, open '${ruta}'`), { code: "ENOENT" });
    const b = typeof c === "string" ? Buffer.from(c, "latin1") : c;
    return b.subarray(0, max + 1);
  };
}

const ENV: Readonly<Record<string, string>> = {
  MAE_WEB_ORIGEN: "https://servidor.example",
  MAE_WEB_OIDC_EMISOR: "https://idp.example/application/o/mae-web/",
  MAE_WEB_OIDC_CLIENTE: "mae-web",
  MAE_WEB_OIDC_SECRETO_FICHERO: RUTA_SECRETO,
  MAE_WEB_OIDC_AUDIENCIA: "https://mae.example",
  MAE_WEB_DEMONIO: "https://mae.example:8443",
  MAE_WEB_ESCUCHA: "0.0.0.0",
  MAE_WEB_PUERTO: "8080",
};

/** Lee con `env` (sobre ENV; undefined quita la variable) y los ficheros dados. */
function leer(
  cambios: Record<string, string | undefined> = {},
  f: Record<string, string | Buffer> = { [RUTA_SECRETO]: SECRETO },
) {
  const env = Object.fromEntries(
    Object.entries({ ...ENV, ...cambios }).filter(([, v]) => v !== undefined),
  );
  return leerConfiguracion(env, ficheros(f));
}

/** Los problemas con que se niega a arrancar (y falla la prueba si arranca). */
function problemas(
  cambios: Record<string, string | undefined> = {},
  f?: Record<string, string | Buffer>,
): string[] {
  try {
    leer(cambios, f);
  } catch (e) {
    if (e instanceof ConfiguracionInvalida) return [...e.problemas];
    throw e;
  }
  throw new Error("arrancó con una configuración que no vale");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("con todo en orden", () => {
  it("da exactamente las opciones de crearServidor, y crearServidor las acepta", () => {
    const c = leer({
      MAE_WEB_EDITOR: "/app/dist-editor",
      MAE_WEB_PLAZO_DEMONIO_MS: "15000",
      MAE_WEB_MAX_SESIONES: "500",
      MAE_WEB_MAX_ENTRADAS: "50",
      MAE_WEB_PROXY_DE_CONFIANZA: "2",
      MAE_WEB_VERSION: "0123abc",
      MAE_WEB_INICIO: "/kb/documentos/",
      MAE_WEB_CONTACTO_ACCESO: "acceso@empresa.example",
      MAE_WEB_ESPERA_ALTA_MIN: "20",
    });
    expect(c.opciones.demonio).toBeInstanceOf(URL);
    expect(c.opciones.demonio.href).toBe("https://mae.example:8443/");
    expect({ ...c.opciones, demonio: c.opciones.demonio.href }).toStrictEqual({
      demonio: "https://mae.example:8443/",
      origen: "https://servidor.example",
      sesiones: {
        oidc: {
          emisor: "https://idp.example/application/o/mae-web/",
          cliente: "mae-web",
          audienciaDemonio: "https://mae.example",
          vuelta: "https://servidor.example/_/vuelta",
          secreto: SECRETO,
          reutilizarAcceso: true,
        },
        maxSesiones: 500,
        maxEntradas: 50,
      },
      plazoMs: 15000,
      editor: { origenes: ["https://servidor.example"], construccion: "/app/dist-editor" },
      registro: { version: "0123abc", proxies: 2 },
      inicio: "/kb/documentos/",
      contactoAcceso: "acceso@empresa.example",
      esperaAltaMin: 20,
    });
    expect(c.escucha).toStrictEqual({ direccion: "0.0.0.0", puerto: 8080 });
    // Sin la construcción (no hay carpeta en la prueba), crearServidor acepta el resto tal cual.
    const { servidor } = crearServidor({ ...c.opciones, editor: { origenes: [] } });
    servidor.close();
  });

  it("crearServidor no acepta un inicio de otro origen («//», «/\\», un esquema), aunque no venga de aquí", () => {
    const c = leer({});
    for (const inicio of [
      "//otro.example/",
      "/\\otro.example/",
      "https://otro.example/",
      "kb/",
      "/a b",
    ])
      expect(() => crearServidor({ ...c.opciones, inicio }), inicio).toThrow(
        "inicio tiene que ser una ruta propia",
      );
    const { servidor } = crearServidor({ ...c.opciones, inicio: "/kb/documentos/" });
    servidor.close();
  });

  it("el emisor y la audiencia, tal cual: con o sin barra final, con ruta, con puerto", () => {
    for (const [emisor, audiencia] of [
      ["https://idp.example/realms/mae", "https://mae.example/"],
      ["https://idp.example", "https://mae.example:8443"],
      ["https://idp.example:8443/a/", "https://mae.example/kb?x=1"],
    ] as const) {
      const c = leer({ MAE_WEB_OIDC_EMISOR: emisor, MAE_WEB_OIDC_AUDIENCIA: audiencia });
      expect(c.opciones.sesiones.oidc.emisor).toBe(emisor);
      expect(c.opciones.sesiones.oidc.audienciaDemonio).toBe(audiencia);
    }
  });

  it("sin las opcionales: ni editor, ni topes (los de omisión de cada módulo)", () => {
    const c = leer();
    expect(c.opciones.editor).toBeUndefined();
    expect(c.opciones.plazoMs).toBeUndefined();
    expect(Object.keys(c.opciones.sesiones)).toEqual(["oidc"]);
  });

  it("el registro de actividad, encendido sin pedirlo: sin proxy de confianza y versión «desarrollo»", () => {
    expect(leer().opciones.registro).toStrictEqual({ version: "desarrollo", proxies: 0 });
    expect(leer({ MAE_WEB_REGISTRO: "1" }).opciones.registro).toStrictEqual({
      version: "desarrollo",
      proxies: 0,
    });
    expect(resumen(leer())).toMatch(/; registro de actividad sí; interno no$/);
  });

  it("MAE_WEB_REGISTRO=0 lo apaga, y la línea del arranque lo dice", () => {
    const c = leer({ MAE_WEB_REGISTRO: "0" });
    expect(c.opciones.registro).toBeUndefined();
    expect(resumen(c)).toMatch(/; registro de actividad no; interno no$/);
  });

  it("el secreto, sin un salto de línea final (\\n o \\r\\n), y nada más quitado", () => {
    for (const fin of ["\n", "\r\n"])
      expect(leer({}, { [RUTA_SECRETO]: SECRETO + fin }).opciones.sesiones.oidc.secreto).toBe(
        SECRETO,
      );
    // Dos saltos no son «el del final»: es otro contenido.
    expect(problemas({}, { [RUTA_SECRETO]: `${SECRETO}\n\n` })).toEqual([
      expect.stringMatching(/^MAE_WEB_OIDC_SECRETO_FICHERO: /),
    ]);
  });

  it("cualquier secreto válido sale tal cual, con o sin el salto final", () => {
    const visible = fc
      .string({
        unit: fc.integer({ min: 0x21, max: 0x7e }).map((n) => String.fromCharCode(n)),
        minLength: SECRETO_MIN,
        maxLength: SECRETO_MAX,
      })
      .filter((s) => s.length >= SECRETO_MIN);
    fc.assert(
      fc.property(visible, fc.constantFrom("", "\n", "\r\n"), (s, fin) => {
        expect(leer({}, { [RUTA_SECRETO]: s + fin }).opciones.sesiones.oidc.secreto).toBe(s);
      }),
    );
  });

  it("las variables de los servicios de Kubernetes (un servicio llamado mae-web) no son erratas", () => {
    const k8s = {
      MAE_WEB_SERVICE_HOST: "10.0.0.1",
      MAE_WEB_SERVICE_PORT: "8080",
      MAE_WEB_SERVICE_PORT_HTTP: "8080",
      MAE_WEB_PORT: "tcp://10.0.0.1:8080",
      MAE_WEB_PORT_8080_TCP: "tcp://10.0.0.1:8080",
      MAE_WEB_PORT_8080_TCP_PROTO: "tcp",
      MAE_WEB_PORT_8080_TCP_PORT: "8080",
      MAE_WEB_PORT_8080_TCP_ADDR: "10.0.0.1",
    };
    expect(() => leer(k8s)).not.toThrow();
    expect(() => leer({ MAE_WEB_PORT_8080_TCP: "tcp://[fd00::1]:8080" })).not.toThrow();
    // Lo que se les parece y no lo es, sí: por el nombre o por el valor.
    for (const [k, v] of [
      ["MAE_WEB_PORT_HTTP", "1"],
      ["MAE_WEB_SERVICE", "1"],
      ["MAE_WEB_PORT_8080_TCP_X", "1"],
      ["MAE_WEB_PORT", "8080"],
      ["MAE_WEB_PORT", "tcp://nombre:8080"],
      ["MAE_WEB_SERVICE_HOST", "nombre"],
      ["MAE_WEB_SERVICE_PORT", "http"],
      ["MAE_WEB_SERVICE_PORT_HTTP", "0"],
      ["MAE_WEB_PORT_8080_TCP", "tcp://10.0.0.1:9090"],
      ["MAE_WEB_PORT_8080_TCP", "udp://10.0.0.1:8080"],
      ["MAE_WEB_PORT_8080_TCP_PROTO", "udp"],
      ["MAE_WEB_PORT_8080_TCP_PORT", "9090"],
      ["MAE_WEB_PORT_8080_TCP_ADDR", "nombre"],
    ] as const)
      expect(problemas({ [k]: v })).toEqual([
        `${k}: no es una variable del servidor (¿una errata?)`,
      ]);
  });

  it("una dirección IPv6 para escuchar, y la autoridad extra en PEM", () => {
    const c = leer(
      { MAE_WEB_ESCUCHA: "::", [CA_EXTRA]: RUTA_CA },
      {
        [RUTA_SECRETO]: SECRETO,
        [RUTA_CA]: PEM,
      },
    );
    expect(c.escucha.direccion).toBe("::");
    expect(resumen(c)).toContain("http://[::]:8080");
  });
});

describe("MAE_WEB_FIRMAR_KBS: las KB en las que el editor firma (ADR-0017)", () => {
  it("kb-id separados por comas (con espacios alrededor), al editor", () => {
    const c = leer({ MAE_WEB_EDITOR: "/app/dist-editor", MAE_WEB_FIRMAR_KBS: "kb-a, kb-b" });
    expect(c.opciones.editor?.firmar).toEqual(["kb-a", "kb-b"]);
    expect(resumen(c)).toContain("firma en kb-a, kb-b");
    // Sin la variable, en ninguna (y nada en las opciones).
    const sin = leer({ MAE_WEB_EDITOR: "/app/dist-editor" });
    expect(sin.opciones.editor).toStrictEqual({
      origenes: ["https://servidor.example"],
      construccion: "/app/dist-editor",
    });
    expect(resumen(sin)).toContain("firma en ninguna KB");
  });
  it("«*»: en todas (un demonio con require_signed_content_ops; una KB nueva no queda sin firmar)", () => {
    for (const v of ["*", " * "]) {
      const c = leer({ MAE_WEB_EDITOR: "/app/dist-editor", MAE_WEB_FIRMAR_KBS: v });
      expect(c.opciones.editor?.firmar).toBe(TODAS);
      expect(resumen(c)).toContain("firma en todas las KB");
    }
  });
  it.each(["*,kb-a", "kb-a,*", "**", "kb-*"])("«%s»: ni todas ni una lista, no arranca", (v) => {
    expect(() => leer({ MAE_WEB_EDITOR: "/app/dist-editor", MAE_WEB_FIRMAR_KBS: v })).toThrow(
      "MAE_WEB_FIRMAR_KBS",
    );
  });
  it.each([
    ["una que no es un kb-id", "kb-a,KB-B"],
    ["una vacía", "kb-a,,kb-b"],
    ["repetida", "kb-a,kb-a"],
    ["vacía del todo", " "],
  ])("%s: no arranca", (_n, v) => {
    expect(() => leer({ MAE_WEB_EDITOR: "/app/dist-editor", MAE_WEB_FIRMAR_KBS: v })).toThrow(
      ConfiguracionInvalida,
    );
  });
  it("sin el editor no tiene sentido: no arranca", () => {
    expect(() => leer({ MAE_WEB_FIRMAR_KBS: "kb-a" })).toThrow(ConfiguracionInvalida);
  });
});

describe("MAE_WEB_CONTACTO_ACCESO: el buzón de la 404 de quien no es de la KB", () => {
  it("sin ella, ninguno", () => {
    expect(leer({}).opciones.contactoAcceso).toBeUndefined();
  });
  it("una dirección sencilla, tal cual", () => {
    for (const v of [
      "it@empresa.example",
      "acceso.kb+mae@sub.empresa.example",
      "a@b.co",
      // 254 caracteres: el tope, que vale (255, en lo que no vale).
      `a@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(61)}.example`,
      `${"a".repeat(64)}@x.example`,
    ])
      expect(leer({ MAE_WEB_CONTACTO_ACCESO: v }).opciones.contactoAcceso, v).toBe(v);
  });
  it("lo demás no arranca, y el mensaje no repite el valor", () => {
    for (const v of [
      "it",
      "@empresa.example",
      "it@",
      "it@localhost",
      "it@empresa.example.",
      "it@-empresa.example",
      "it@empresa-.example",
      "it@@empresa.example",
      "it @empresa.example",
      "it@empresa.example?subject=x",
      "it%40@empresa.example",
      '"it"@empresa.example',
      "it@empresa.example\n",
      "<it@empresa.example>",
      "it@empresa.example,otro@empresa.example",
      "ñ@empresa.example",
      `${"a".repeat(65)}@x.example`,
      `a@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(62)}.example`,
      "javascript:alert(1)//@x.example",
    ]) {
      const p = problemas({ MAE_WEB_CONTACTO_ACCESO: v });
      expect(p, v).toStrictEqual([
        "MAE_WEB_CONTACTO_ACCESO: una dirección de correo (un buzón: nombre@dominio, en ASCII)",
      ]);
    }
    expect(problemas({ MAE_WEB_CONTACTO_ACCESO: "" })).toStrictEqual([
      "MAE_WEB_CONTACTO_ACCESO: está vacía (para no darla, quítala)",
    ]);
  });
});

describe("MAE_WEB_ESPERA_ALTA_MIN: lo que la página de la clave espera el alta", () => {
  it("sin ella, nada (la página, lo suyo); de 1 a 240 minutos", () => {
    expect(leer({}).opciones.esperaAltaMin).toBeUndefined();
    for (const [v, n] of [
      ["1", 1],
      ["20", 20],
      ["240", 240],
    ] as const)
      expect(leer({ MAE_WEB_ESPERA_ALTA_MIN: v }).opciones.esperaAltaMin).toBe(n);
    for (const v of ["0", "241", "-5", "1.5", "20m", "1e2", " 20"])
      expect(problemas({ MAE_WEB_ESPERA_ALTA_MIN: v }), v).toHaveLength(1);
  });
});

describe("lo que falta", () => {
  const obligatorias = [
    VARIABLES.origen,
    VARIABLES.emisor,
    VARIABLES.cliente,
    VARIABLES.secreto,
    VARIABLES.audiencia,
    VARIABLES.demonio,
    VARIABLES.escucha,
    VARIABLES.puerto,
  ];

  it.each(obligatorias)("sin %s, no arranca y la nombra", (k) => {
    expect(problemas({ [k]: undefined })).toEqual([`${k}: falta`]);
    // Vacía es como si no estuviera.
    expect(problemas({ [k]: "" })).toEqual([`${k}: falta`]);
  });

  it("sin ninguna, las nombra todas a la vez", () => {
    const sin = Object.fromEntries(obligatorias.map((k) => [k, undefined]));
    expect(problemas(sin)).toEqual(expect.arrayContaining(obligatorias.map((k) => `${k}: falta`)));
    expect(problemas(sin)).toHaveLength(obligatorias.length);
  });
});

describe("lo que no vale", () => {
  // La variable, su valor y lo que dice el problema (el de esa guarda, no el de otra).
  const casos: [string, string, string][] = [
    [VARIABLES.inicio, "kb/documentos/", "una ruta de este servidor"],
    [VARIABLES.inicio, "//otro.example/", "una ruta de este servidor"],
    [VARIABLES.inicio, "/\\otro.example/", "una ruta de este servidor"],
    [VARIABLES.inicio, "https://otro.example/", "una ruta de este servidor"],
    [VARIABLES.inicio, "/kb/ a/", "una ruta de este servidor"],
    [VARIABLES.inicio, "/kb/\n", "una ruta de este servidor"],
    [VARIABLES.inicio, "/kb/\u00f1/", "una ruta de este servidor"],
    [VARIABLES.origen, "https://servidor.example/", "origen https exacto"],
    [VARIABLES.origen, "https://servidor.example/lector", "origen https exacto"],
    [VARIABLES.origen, "http://servidor.example", "origen https exacto"],
    [VARIABLES.origen, "https://servidor.example:443", "origen https exacto"],
    [VARIABLES.origen, "servidor.example", "origen https exacto"],
    [VARIABLES.origen, "https://servidor.example.", "origen https exacto"],
    [VARIABLES.origen, "https://SERVIDOR.example", "origen https exacto"],
    [VARIABLES.emisor, "http://idp.example/", "tiene que ser una URL https"],
    [VARIABLES.emisor, "https://u@idp.example/", "tiene que ser una URL https"],
    [VARIABLES.emisor, "https://u:c@idp.example/", "tiene que ser una URL https"],
    [VARIABLES.emisor, "https://idp.example/?a=1", "tiene que ser una URL https"],
    [VARIABLES.emisor, "https://idp.example/?", "tiene que ser una URL https"],
    [VARIABLES.emisor, "https://idp.example/a?", "tiene que ser una URL https"],
    [VARIABLES.emisor, "https://idp.example/#", "tiene que ser una URL https"],
    [VARIABLES.emisor, "no es una URL", "tiene que ser una URL https"],
    [VARIABLES.emisor, " https://idp.example/a/", "tiene que ser una URL https"],
    [VARIABLES.emisor, "https://idp.example/a/\n", "tiene que ser una URL https"],
    [VARIABLES.emisor, "https://IDP.example/a", "tiene que ser una URL https"],
    [VARIABLES.emisor, "https://idp.example\\a", "tiene que ser una URL https"],
    [VARIABLES.emisor, "https://idp.example./", "tiene que ser una URL https"],
    [VARIABLES.emisor, "https://idp.example.", "tiene que ser una URL https"],
    [VARIABLES.cliente, "mae web", "de 1 a 128"],
    [VARIABLES.cliente, "x".repeat(129), "de 1 a 128"],
    [VARIABLES.audiencia, "http://mae.example", "tiene que ser una URL https"],
    [VARIABLES.audiencia, "https://u@mae.example", "tiene que ser una URL https"],
    [VARIABLES.audiencia, "https://mae.example/#x", "tiene que ser una URL https"],
    [VARIABLES.audiencia, "mae-web", "tiene que ser una URL https"],
    [VARIABLES.audiencia, " https://mae.example/a/", "tiene que ser una URL https"],
    [VARIABLES.audiencia, "https://mae.example/a/\n", "tiene que ser una URL https"],
    [VARIABLES.audiencia, "https://IDP.example/a", "tiene que ser una URL https"],
    [VARIABLES.audiencia, "https://mae.example\\a", "tiene que ser una URL https"],
    [VARIABLES.audiencia, "https://mae.example./", "tiene que ser una URL https"],
    [VARIABLES.audiencia, "https://mae.example.", "tiene que ser una URL https"],
    [VARIABLES.demonio, "https://mae.example/", "origen https exacto"],
    [VARIABLES.demonio, "http://mae.example", "origen https exacto"],
    [VARIABLES.demonio, "https://mae.example/api", "origen https exacto"],
    [VARIABLES.demonio, "https://mae.example.", "origen https exacto"],
    [VARIABLES.demonio, "https://mae.example.:8443", "origen https exacto"],
    [VARIABLES.escucha, "localhost", "dirección IP"],
    [VARIABLES.escucha, "0.0.0.0:8080", "dirección IP"],
    [VARIABLES.puerto, "0", "entre 1 y 65535"],
    [VARIABLES.puerto, "65536", "entre 1 y 65535"],
    [VARIABLES.puerto, "080", "entre 1 y 65535"],
    [VARIABLES.puerto, "8080 ", "entre 1 y 65535"],
    [VARIABLES.puerto, "-1", "entre 1 y 65535"],
    [VARIABLES.editor, "dist-editor", "ruta absoluta"],
    [VARIABLES.editor, "", "está vacía"],
    [VARIABLES.secreto, "secretos/cliente", "ruta absoluta"],
    [VARIABLES.secreto, "/no/existe", "no se puede leer"],
    [CA_EXTRA, "/no/existe", "no se puede leer"],
    [CA_EXTRA, RUTA_SECRETO, "certificado en PEM"],
    [CA_EXTRA, "ca.pem", "ruta absoluta"],
    [CA_EXTRA, "", "ruta absoluta"],
    [VARIABLES.registro, "no", "tiene que ser 1"],
    [VARIABLES.registro, "true", "tiene que ser 1"],
    [VARIABLES.registro, "", "está vacía"],
    [VARIABLES.proxies, "0", "entre 1 y 10"],
    [VARIABLES.proxies, "11", "entre 1 y 10"],
    [VARIABLES.proxies, "sí", "entre 1 y 10"],
    [VARIABLES.version, "a b", "de 1 a 64"],
    [VARIABLES.version, "x".repeat(65), "de 1 a 64"],
    [VARIABLES.version, "v1\n", "de 1 a 64"],
    // El valor da igual (lo que no vale es la variable), y va en el nombre de la prueba: uno fijo, sin
    // forma de secreto (SECRETO cambia en cada pasada, y el corredor de mutantes compara los nombres).
    ["MAE_WEB_OIDC_SECRETO", "un-valor-que-no-se-usa", "no es una variable del servidor"],
    ["MAE_WEB_PUERTOS", "8080", "no es una variable del servidor"],
  ];
  it.each(casos)("%s = %j: no arranca, la nombra y dice «%s»", (k, v, dice) => {
    const p = problemas({ [k]: v });
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(new RegExp(`^${k}: `));
    expect(p[0]).toContain(dice);
  });

  it("ningún mensaje repite el valor que no vale", () => {
    for (const [k, v] of casos) {
      if (v.length < 4) continue;
      for (const p of problemas({ [k]: v })) expect(p.slice(k.length)).not.toContain(v);
    }
  });

  it("de una lectura que falla, solo el código del error (ni su mensaje)", () => {
    const p = problemas({ [VARIABLES.secreto]: "/no/existe" });
    expect(p).toEqual([`${VARIABLES.secreto}: no se puede leer el fichero (ENOENT)`]);
  });

  it.each(
    Object.entries({
      plazo: VARIABLES.plazo,
      maxSesiones: VARIABLES.maxSesiones,
      maxEntradas: VARIABLES.maxEntradas,
    }),
  )("%s (%s): de su mínimo a su máximo; uno menos o uno más, no", (clave, k) => {
    const t = TOPES[clave as keyof typeof TOPES];
    expect(() => leer({ [k]: String(t.min) })).not.toThrow();
    expect(() => leer({ [k]: String(t.max) })).not.toThrow();
    for (const v of [String(t.min - 1), String(t.max + 1), "1e4", "10.5", "diez", ""]) {
      const p = problemas({ [k]: v });
      expect(p).toHaveLength(1);
      expect(p[0]).toMatch(new RegExp(`^${k}: `));
    }
  });

  it("el plazo, en milisegundos: 10 (segundos, por error) no arranca", () => {
    expect(TOPES.plazo.min).toBeGreaterThan(10);
    expect(problemas({ [VARIABLES.plazo]: "10" })).toHaveLength(1);
  });

  it("el mínimo del secreto: 32 caracteres, 128 bits aun en hexadecimal (RFC 6749 §10.10)", () => {
    expect(SECRETO_MIN * 4).toBeGreaterThanOrEqual(128);
    expect(() => leer({}, { [RUTA_SECRETO]: "a".repeat(SECRETO_MIN) })).not.toThrow();
    expect(() => leer({}, { [RUTA_SECRETO]: "a".repeat(SECRETO_MAX) })).not.toThrow();
    for (const s of [
      "a".repeat(SECRETO_MIN - 1),
      "a".repeat(SECRETO_MAX + 1),
      `${"a".repeat(20)} ${"b".repeat(20)}`,
      `${"a".repeat(20)}\t${"b".repeat(20)}`,
      `${"a".repeat(40)}ñ`,
      `\n${"a".repeat(40)}`,
      "",
    ])
      expect(problemas({}, { [RUTA_SECRETO]: s })).toEqual([
        expect.stringMatching(
          /^MAE_WEB_OIDC_SECRETO_FICHERO: el fichero no tiene un secreto válido/,
        ),
      ]);
  });

  it("la autoridad: hasta CA_MAX bytes con un certificado; uno más, no", () => {
    const con = (n: number) =>
      Buffer.concat([Buffer.from(PEM), Buffer.alloc(n - PEM.length, 0x0a)]);
    const f = (b: Buffer) => ({ [RUTA_SECRETO]: SECRETO, [RUTA_CA]: b });
    expect(() => leer({ [CA_EXTRA]: RUTA_CA }, f(con(CA_MAX)))).not.toThrow();
    expect(problemas({ [CA_EXTRA]: RUTA_CA }, f(con(CA_MAX + 1)))).toEqual([
      `${CA_EXTRA}: el fichero no tiene un certificado en PEM`,
    ]);
  });

  it("un fichero enorme (no el del secreto) no se lee entero", () => {
    let pedido = -1;
    const leerTope: LeerFichero = (_ruta, max) => {
      pedido = max;
      return Buffer.alloc(Math.min(max, 4 * SECRETO_MAX) + 1, 0x61);
    };
    expect(() => leerConfiguracion(ENV, leerTope)).toThrow(ConfiguracionInvalida);
    expect(pedido).toBeLessThanOrEqual(SECRETO_MAX + 2);
  });

  it("leerConTope: como mucho max + 1 bytes, también de lo que no se acaba (/dev/zero)", () => {
    const dir = mkdtempSync(join(tmpdir(), "mae-web-configuracion-"));
    try {
      const f = join(dir, "secreto");
      writeFileSync(f, "0123456789");
      expect(leerConTope(f, 3).toString()).toBe("0123");
      expect(leerConTope(f, 100).toString()).toBe("0123456789");
      expect(leerConTope("/dev/zero", 100)).toHaveLength(101);
      expect(() => leerConTope(join(dir, "no-existe"), 10)).toThrow(
        expect.objectContaining({ code: "ENOENT" }),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("NODE_TLS_REJECT_UNAUTHORIZED: no se arranca sin comprobar certificados", () => {
  it("con 0 no arranca, y el mensaje nombra la variable", () => {
    expect(problemas({ [TLS_APAGADO]: "0" })).toEqual([
      "NODE_TLS_REJECT_UNAUTHORIZED: con 0, Node no comprueba los certificados TLS; quítala del entorno",
    ]);
  });

  // Node solo apaga la comprobación con la cadena exacta "0": lo demás la deja puesta.
  it.each([undefined, "1", "", "00", " 0", "0 ", "false"])("con %j arranca", (v) => {
    expect(() => leer({ [TLS_APAGADO]: v })).not.toThrow();
  });
});

describe("el secreto no sale", () => {
  /** Lo que no tiene que aparecer: el secreto y cualquier trozo suyo de 8 caracteres. */
  function sinSecreto(texto: string, secreto: string): void {
    for (let i = 0; i + 8 <= secreto.length; i++)
      expect(texto).not.toContain(secreto.slice(i, i + 8));
  }

  it("ni en los mensajes (con el secreto bueno, o malo, y otra cosa que falla) ni en el registro", () => {
    const espias = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    const malos = [`${SECRETO} con un espacio`, SECRETO.slice(0, 20), `${SECRETO}\n\n`];
    for (const s of [SECRETO, ...malos])
      for (const cambio of [{}, { MAE_WEB_PUERTO: "0" }, { MAE_WEB_OIDC_SECRETO: s }])
        try {
          leer(cambio, { [RUTA_SECRETO]: s });
        } catch (e) {
          expect(e).toBeInstanceOf(ConfiguracionInvalida);
          sinSecreto((e as Error).message, s);
          sinSecreto(String((e as Error).stack), s);
        }
    for (const e of espias) expect(e).not.toHaveBeenCalled();
  });

  it("cualquier secreto, con cualquier otra variable mal: el mensaje no lleva ni un trozo", () => {
    const visible = fc
      .string({
        unit: fc.integer({ min: 0x21, max: 0x7e }).map((n) => String.fromCharCode(n)),
        minLength: SECRETO_MIN,
        maxLength: 80,
      })
      .filter((s) => s.length >= SECRETO_MIN);
    fc.assert(
      fc.property(
        visible,
        fc.constantFrom(...Object.values(VARIABLES).filter((k) => k !== VARIABLES.secreto)),
        (s, k) => {
          // La variable, con el secreto como valor: tampoco se repite.
          try {
            leer({ [k]: s }, { [RUTA_SECRETO]: s });
          } catch (e) {
            sinSecreto((e as Error).message, s);
          }
        },
      ),
    );
  });

  it("ni en la línea del arranque", () => {
    const c = leer({ MAE_WEB_EDITOR: "/app/dist-editor" });
    const l = resumen(c);
    sinSecreto(l, SECRETO);
    expect(l).not.toContain(RUTA_SECRETO);
    expect(l).toBe(
      "servidor: http://0.0.0.0:8080 para https://servidor.example; demonio https://mae.example:8443; " +
        "emisor https://idp.example/application/o/mae-web/; editor sí; firma en ninguna KB; registro de actividad sí; " +
        "interno no",
    );
  });
});

describe("el puerto interno (la salud y las métricas)", () => {
  const RUTA_TOKEN = "/run/secretos/metricas";
  const TOKEN = randomBytes(24).toString("base64url");

  it("sin MAE_WEB_INTERNO_PUERTO, no hay", () => {
    const c = leer();
    expect(c.interno).toBeUndefined();
    expect(c.opciones.interno).toBeUndefined();
  });

  it("con él: en la dirección pública, salvo otra; la versión, la del registro", () => {
    const c = leer({ MAE_WEB_INTERNO_PUERTO: "9464", MAE_WEB_VERSION: "0123abc" });
    expect(c.interno).toStrictEqual({ direccion: "0.0.0.0", puerto: 9464 });
    expect(c.opciones.interno).toStrictEqual({ version: "0123abc" });
    const d = leer({ MAE_WEB_INTERNO_PUERTO: "9464", MAE_WEB_INTERNO_ESCUCHA: "127.0.0.1" });
    expect(d.interno).toStrictEqual({ direccion: "127.0.0.1", puerto: 9464 });
    expect(resumen(d)).toContain("; interno http://127.0.0.1:9464 (métricas sin token)");
    // Con el registro apagado, la versión sigue en las métricas.
    expect(
      leer({ MAE_WEB_INTERNO_PUERTO: "9464", MAE_WEB_REGISTRO: "0" }).opciones.interno,
    ).toStrictEqual({
      version: "desarrollo",
    });
  });

  it("un puerto que no vale, el mismo que el público, o una dirección sin puerto: no arranca", () => {
    for (const v of ["0", "65536", "x", "09464", "-1"])
      expect(problemas({ MAE_WEB_INTERNO_PUERTO: v }), v).toEqual([
        "MAE_WEB_INTERNO_PUERTO: tiene que ser un entero entre 1 y 65535",
      ]);
    expect(problemas({ MAE_WEB_INTERNO_PUERTO: "8080" })).toEqual([
      "MAE_WEB_INTERNO_PUERTO: tiene que ser otro que MAE_WEB_PUERTO (las métricas no van al puerto público)",
    ]);
    expect(problemas({ MAE_WEB_INTERNO_ESCUCHA: "127.0.0.1" })).toEqual([
      "MAE_WEB_INTERNO_ESCUCHA: solo con MAE_WEB_INTERNO_PUERTO",
    ]);
    expect(
      problemas({ MAE_WEB_INTERNO_PUERTO: "9464", MAE_WEB_INTERNO_ESCUCHA: "localhost" }),
    ).toEqual([
      "MAE_WEB_INTERNO_ESCUCHA: tiene que ser una dirección IP (0.0.0.0, ::, 127.0.0.1…)",
    ]);
  });

  it("el token de /metricas, de un fichero, sin el salto final; nunca en un mensaje", () => {
    const f = { [RUTA_SECRETO]: SECRETO, [RUTA_TOKEN]: `${TOKEN}\n` };
    const c = leer(
      { MAE_WEB_INTERNO_PUERTO: "9464", MAE_WEB_METRICAS_TOKEN_FICHERO: RUTA_TOKEN },
      f,
    );
    expect(c.opciones.interno).toStrictEqual({ version: "desarrollo", token: TOKEN });
    const l = resumen(c);
    expect(l).toContain("(métricas con token)");
    expect(l).not.toContain(TOKEN.slice(0, 12));
    expect(l).not.toContain(RUTA_TOKEN);
    // Uno corto: no arranca, y el mensaje no lo repite.
    const corto = TOKEN.slice(0, SECRETO_MIN - 1);
    const p = problemas(
      { MAE_WEB_INTERNO_PUERTO: "9464", MAE_WEB_METRICAS_TOKEN_FICHERO: RUTA_TOKEN },
      { [RUTA_SECRETO]: SECRETO, [RUTA_TOKEN]: corto },
    );
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(/^MAE_WEB_METRICAS_TOKEN_FICHERO: el fichero no tiene un token válido/);
    expect(p.join("\n")).not.toContain(corto.slice(0, 12));
  });

  it("el token sin el puerto, en una ruta relativa o en un fichero que no está: no arranca", () => {
    expect(
      problemas(
        { MAE_WEB_METRICAS_TOKEN_FICHERO: RUTA_TOKEN },
        { [RUTA_SECRETO]: SECRETO, [RUTA_TOKEN]: TOKEN },
      ),
    ).toEqual(["MAE_WEB_METRICAS_TOKEN_FICHERO: solo con MAE_WEB_INTERNO_PUERTO"]);
    expect(
      problemas({ MAE_WEB_INTERNO_PUERTO: "9464", MAE_WEB_METRICAS_TOKEN_FICHERO: "metricas" }),
    ).toEqual(["MAE_WEB_METRICAS_TOKEN_FICHERO: tiene que ser una ruta absoluta"]);
    expect(
      problemas({ MAE_WEB_INTERNO_PUERTO: "9464", MAE_WEB_METRICAS_TOKEN_FICHERO: RUTA_TOKEN }),
    ).toEqual(["MAE_WEB_METRICAS_TOKEN_FICHERO: no se puede leer el fichero (ENOENT)"]);
  });
});

describe("MAE_WEB_KB_POR_OMISION y MAE_WEB_KBS_ANTIGUAS: las direcciones del sitio de antes", () => {
  const KB = "0eecc885-b0f2-49e0-982d-e3918374cded";

  it("sin ninguna, ninguna redirección", () => {
    expect(leer({}).opciones.antiguas).toBeUndefined();
  });

  it("la de omisión, la lista, o las dos", () => {
    expect(leer({ MAE_WEB_KB_POR_OMISION: KB }).opciones.antiguas).toStrictEqual({
      porOmision: KB,
      kbs: [],
    });
    expect(leer({ MAE_WEB_KBS_ANTIGUAS: `${KB}, otra` }).opciones.antiguas).toStrictEqual({
      kbs: [KB, "otra"],
    });
    expect(
      leer({ MAE_WEB_KB_POR_OMISION: "otra", MAE_WEB_KBS_ANTIGUAS: KB }).opciones.antiguas,
    ).toStrictEqual({ porOmision: "otra", kbs: [KB] });
  });

  it("lo que no es un kb-id, o una lista con repetidos o huecos, no arranca", () => {
    for (const v of ["Mayus", "-a", "a/b", "a b", "x".repeat(64)])
      expect(problemas({ MAE_WEB_KB_POR_OMISION: v }), v).toStrictEqual([
        "MAE_WEB_KB_POR_OMISION: un kb-id (minúsculas, cifras y «-»)",
      ]);
    for (const v of [`${KB},${KB}`, `${KB},`, "a,,b", "A"])
      expect(problemas({ MAE_WEB_KBS_ANTIGUAS: v }), v).toStrictEqual([
        "MAE_WEB_KBS_ANTIGUAS: kb-id distintos, separados por comas (minúsculas, cifras y «-»)",
      ]);
  });
});

describe("MAE_WEB_RUTAS_ANTIGUAS: el mapa de las rutas por nombre del sitio de antes", () => {
  const KB = "0eecc885-b0f2-49e0-982d-e3918374cded";
  const RUTA = "/run/config/rutas-antiguas.json";
  const MAPA = JSON.stringify({ schema: 1, rutas: { "/a/b": { kb: KB, id: "x" } } });
  const conMapa = (texto: string | Buffer) => ({ [RUTA_SECRETO]: SECRETO, [RUTA]: texto });

  it("leído al arrancar: con él, las redirecciones, aunque no haya KB por omisión", () => {
    const a = leer({ MAE_WEB_RUTAS_ANTIGUAS: RUTA }, conMapa(MAPA)).opciones.antiguas;
    expect(a?.kbs).toEqual([]);
    expect(a?.porOmision).toBeUndefined();
    expect(a?.mapa?.rutas.get("/a/b")?.lector).toBe(`/kb/${KB}/x`);
  });

  const DETALLE = (n: number) =>
    `MAE_WEB_RUTAS_ANTIGUAS: el mapa no vale (MapaInvalido, ${String(n)} problema(s)); ` +
    "el detalle, con comprobar-rutas-antiguas.ts";

  it("la línea del arranque no dice nada del fichero: ni rutas, ni nombres de página, ni claves", () => {
    for (const texto of [
      JSON.stringify({ schema: 1, rutas: { "/pagina-reservada": { kb: "K", id: "x" } } }),
      JSON.stringify({ schema: 1, rutas: {}, "clave-reservada": 1 }),
    ])
      expect(problemas({ MAE_WEB_RUTAS_ANTIGUAS: RUTA }, conMapa(texto))).toEqual([DETALLE(1)]);
  });

  it("un mapa que no vale, que no es UTF-8, que no está o una ruta relativa: no arranca", () => {
    expect(problemas({ MAE_WEB_RUTAS_ANTIGUAS: RUTA }, conMapa('{"schema":2,"rutas":{}}'))).toEqual(
      [DETALLE(1)],
    );
    expect(
      problemas({ MAE_WEB_RUTAS_ANTIGUAS: RUTA }, conMapa(Buffer.from([0x7b, 0xff, 0x7d]))),
    ).toEqual(["MAE_WEB_RUTAS_ANTIGUAS: el fichero no es UTF-8"]);
    expect(problemas({ MAE_WEB_RUTAS_ANTIGUAS: RUTA })[0]).toMatch(
      /^MAE_WEB_RUTAS_ANTIGUAS: no se puede leer el fichero/,
    );
    expect(problemas({ MAE_WEB_RUTAS_ANTIGUAS: "rutas.json" })).toEqual([
      "MAE_WEB_RUTAS_ANTIGUAS: tiene que ser una ruta absoluta (el fichero del mapa)",
    ]);
  });
});
