// SPDX-License-Identifier: GPL-3.0-or-later
// Quitar a alguien de un grupo: cuándo deja de entrar (como mucho, lo que dura un token de acceso),
// contra el authentik de desarrollo y un
// demonio de usar y tirar con la puerta de grupo del demonio (desarrollo/authentik.ts,
// configuracionDemonio: allowed_groups): npm run test:navegador:oidc.
//
// El demonio mira los grupos del token que le llega, no los del proveedor: lo que se prueba es qué
// hace el proveedor al renovar (¿niega la renovación, o da un token sin el grupo?) y que el demonio
// niega ese token. Sin esperar a ningún reloj: la renovación se pide en el acto (la segunda llamada a
// acceso() renueva). Lo que tarda de verdad en un despliegue es lo que dure el token de acceso que
// ya tenía (aquí se fijan 5 min) y cuándo renueve el servidor.
//
// - Con el grupo: el token lo trae y kb/query.my_kbs contesta.
// - Fuera del grupo: el token de antes sigue valiendo (el demonio no pregunta al proveedor); el
//   renovado no lo trae y el demonio lo niega (403 group_required en kb/query.* y en /ws/ticket).
// - De vuelta en el grupo, la renovación siguiente lo trae otra vez.
// Cada paso deja a usuario1 en el grupo al acabar, también si falla (las de OIDC corren de una en una).
import { expect, test } from "@playwright/test";
import { GRUPO_DEMONIO, ponerEnGrupo } from "../../../desarrollo/authentik.ts";
import { origenVite, pedirHttps, type RespuestaHttp } from "../../../desarrollo/ws.ts";
import { entrarDesdeLaPrueba, reclamaciones } from "./oidc-comun.ts";

// Cada prueba se prepara sola (vincula, desvincula, entra): una que falla no deja sin correr a las
// demás. De una en una lo hace la configuración (workers: 1 con OIDC), no el modo.
test.describe.configure({ mode: "default", timeout: 240_000 });

/** Lo que dura el token de acceso en el blueprint de desarrollo. */
const VIDA_ACCESO_S = 300;

/** El estado y el kind (o, si no, error) de una respuesta del escucha. */
function negativa(r: RespuestaHttp): [number, string] {
  let o: Record<string, unknown> = {};
  try {
    o = JSON.parse(r.cuerpo) as Record<string, unknown>;
  } catch {
    // sin cuerpo JSON
  }
  const k = typeof o["kind"] === "string" ? o["kind"] : o["error"];
  return [r.estado, typeof k === "string" ? k : "?"];
}

const misKbs = (t: string) =>
  pedirHttps(
    "POST",
    "/",
    { Authorization: `Bearer ${t}`, "Content-Type": "application/json" },
    {},
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "kb/query.my_kbs", params: {} }),
  );

const ticket = (t: string) =>
  pedirHttps("POST", "/ws/ticket", { Authorization: `Bearer ${t}`, Origin: origenVite() });

const grupos = (t: string): unknown[] => {
  const g = reclamaciones(t)["groups"];
  return Array.isArray(g) ? g : [];
};

// Si una vuelta anterior se cortó con usuario1 fuera del grupo, las demás pruebas fallarían por eso.
test.afterAll(async () => {
  await ponerEnGrupo("usuario1", GRUPO_DEMONIO, true);
});

test("sin navegador, quitada del grupo del demonio: el token de antes vale hasta que caduca; el renovado no trae el grupo y el demonio lo niega; de vuelta, lo trae otra vez", async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "sin navegador: una vez basta");
  await ponerEnGrupo("usuario1", GRUPO_DEMONIO, true);
  const usuario1 = await entrarDesdeLaPrueba(browser, "usuario1");

  const t1 = await usuario1.acceso();
  expect(grupos(t1)).toContain(GRUPO_DEMONIO);
  const r1 = reclamaciones(t1);
  // La cota de la revocación: lo que dura un token de acceso. Como
  // mucho VIDA_ACCESO_S; authentik toma iat y exp de dos lecturas del reloj, cada una en segundos enteros,
  // y una vez dio 299: un segundo menos es la misma cota, no otra.
  const vida = Number(r1["exp"]) - Number(r1["iat"]);
  expect(vida).toBeLessThanOrEqual(VIDA_ACCESO_S);
  expect(vida).toBeGreaterThanOrEqual(VIDA_ACCESO_S - 1);
  expect(negativa(await misKbs(t1))[0]).toBe(200);

  await ponerEnGrupo("usuario1", GRUPO_DEMONIO, false);
  try {
    // El demonio no pregunta al proveedor: el token de antes sigue valiendo hasta su «exp».
    expect(negativa(await misKbs(t1))[0]).toBe(200);

    // Renovar: el proveedor da un token nuevo con los grupos de ahora, sin el del demonio, y el
    // demonio lo niega.
    const t2 = await usuario1.acceso();
    expect(grupos(t2)).not.toContain(GRUPO_DEMONIO);
    expect(negativa(await misKbs(t2))).toEqual([403, "group_required"]);
    expect(negativa(await ticket(t2))).toEqual([403, "group_required"]);
  } finally {
    await ponerEnGrupo("usuario1", GRUPO_DEMONIO, true);
  }

  // De vuelta en el grupo: la renovación siguiente lo trae y el demonio contesta.
  const t3 = await usuario1.acceso();
  expect(grupos(t3)).toContain(GRUPO_DEMONIO);
  expect(negativa(await misKbs(t3))[0]).toBe(200);
});
