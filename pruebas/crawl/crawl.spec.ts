// SPDX-License-Identifier: GPL-3.0-or-later
// El rastreo de lo servido: una sesión de lector recorre la KB entera como la lee y lo que mae-web
// le sirve va a unas comprobaciones externas, que corren fuera de este repositorio
// (CRAWL_CHECKER; crawl-env.ts). El recorrido, en walk.ts.
//
//   npx playwright test -c playwright.crawl.config.ts
//
// Falla si las comprobaciones encuentran algo o no pudieron comprobar, y en todo lo que dice
// walk.ts (una página sin ver, la lista a medias, un secreto en el volcado).
import { expect, test } from "@playwright/test";
import { describeVerdicts } from "../../src/crawl/crawl.ts";
import { signIn } from "../lab/lab-sesion.ts";
import { crawl } from "./walk.ts";
import { readCrawlConfig } from "./crawl-env.ts";

const cfg = readCrawlConfig();

test("rastreo: lo servido, a las comprobaciones externas", async ({ page }) => {
  test.setTimeout(60 * 60_000);
  // La sesión no usa la KB (entra al sitio): `kb` solo cumple el tipo de LabConfig.
  await signIn(page, { ...cfg, kb: cfg.kbs[0] ?? "" });
  const r = await crawl(page, {
    baseUrl: cfg.baseUrl,
    kbs: cfg.kbs,
    dump: cfg.dump,
    checker: cfg.checker,
    secrets: [
      cfg.password,
      encodeURIComponent(cfg.password),
      JSON.stringify(cfg.password).slice(1, -1),
      cfg.totpBase32.toLowerCase(),
      cfg.totpBase32,
      cfg.totpBase32.replace(/\s+/g, ""),
      cfg.totpSecretHex,
      cfg.totpSecretHex.toUpperCase(),
    ],
  });
  expect(
    r.verdict,
    `las comprobaciones externas, sobre lo servido: ${describeVerdicts(r.perKb)}`,
  ).toBe("clean");
});
