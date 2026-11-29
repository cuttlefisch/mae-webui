# SPDX-License-Identifier: GPL-3.0-or-later
"""Mutantes del Worker de mae-org y sus módulos (src/mae-org/), y de lo del editor que se prueba sin
el demonio (src/editor/vista-previa.ts, ampliar.ts, vista-enlace.ts, formato-cm.ts, ordenes-cm.ts,
barra.ts; la entrada OIDC: oidc.ts, sesion.ts, identidad.ts, y la pasarela y el authentik de
desarrollo que la acompañan), la cabecera de org-literal-v1 (src/lector/org-literal.ts) y lo que
fija vendor/mae-crypto/fijado.env: cada uno quita un mecanismo y alguna prueba (unitaria o de
navegador) tiene que caer.

ADR-0013: una prueba que no cae cuando se rompe su mecanismo no prueba nada. Cada mutante se aplica
a una copia del repositorio (con node_modules enlazado) y se corren las pruebas unitarias (Vitest) y
las de navegador (Playwright, Chromium y Firefox), cada copia en su propio puerto.

Basta con una prueba que caiga: cada suite para en su primer fallo, y la de navegador solo corre si
las unitarias no mataron al mutante. Un mutante cuenta como MUERTO solo si alguna prueba *falla* por
una aserción (lo dicen los informes JSON), y como VIVO solo si pasa todas las suites con todas las
pruebas que pasan sin mutar. Lo demás se dice aparte:
- NO VIABLE: el mutante no carga (un fichero de pruebas no compila o no se puede importar);
- SIN RESULTADO: mientras corría, el núcleo mató algún proceso (falta de memoria, una señal); se
  repite una vez antes de decirlo. O la prueba que lo mató tampoco pasa sin mutar (ver abajo);
- ERROR: una suite no llegó a correr (el servidor no arranca, no hay informe, se colgó): un puerto
  ocupado no puede pasar por una prueba que cae;
- FRAGMENTO: el fragmento ya no está una sola vez (el código cambió y la lista también tiene que
  cambiar).

Sale con 1 si algún mutante no sale MUERTO.

Uso, desde la raíz:
  python3 pruebas/mutar_mae_org.py [--desde REF] [--trabajos N] [--continuar] [nombre-de-mutante ...]
TMPDIR decide dónde van las copias.

Para que cueste poco sin probar menos:
- La copia de trabajo se fotografía una vez al empezar, y cada mutante sale de esa foto: lo que cambie
  en la copia de trabajo mientras corre no entra a medias.
- Primero la prueba que lo mató la última vez, sola (sea unitaria, del entorno o de navegador): el
  registro de asesinos, estado del corredor fuera del repositorio (.cache/mutantes/asesinos-*.json, un
  mutante por línea: {suite, fichero, prueba, proyecto}); una copia de trabajo nueva empieza sin él y
  su primera pasada lo escribe. Si no cae
  (o ya no está, y se avisa), las unitarias que importan su fichero (`vitest related`), y después
  las suites enteras, como siempre. Un mutante solo sale VIVO si pasan todas.
- La línea base: cada suite, sin mutar, una vez por pasada y solo si algún mutante la necesita
  (`Bases`); tiene que pasar entera, o la pasada se para. Una suite en la que pasan menos pruebas que
  sin mutar es un ERROR, no un VIVO: alguna no corrió (o se saltó).
- Cada MUERTO, confirmado (`confirmar`): en cuanto un mutante cae, la prueba que lo mató corre otra
  vez, sola y sin mutar, en otra copia y con los demás mutantes aún corriendo (la misma carga). Si
  ahí también cae (o no llega a pasar), la muerte puede ser de la carga y no del mutante: el mutante
  sale SIN RESULTADO (no se repite) y la pasada, NO FIABLE, sin apuntar ningún MUERTO en el
  registro. La línea base sola no lo ve: corre al empezar, casi sin carga. Si la prueba del
  registro es de navegador o del entorno (SUITES_ADELANTADAS), su confirmación empieza a la vez que
  el mutante: lo suele matar al acabar el plazo de una aserción, y la confirmación cabe en esa
  espera. Solo vale si la que lo mató es esa (`misma_prueba`).
- Sin la caché de módulos de Vitest en disco: cada copia tiene su ruta, así que no se reaprovechaba y
  solo crecía.
- Varios mutantes a la vez (--trabajos N, o MAE_WEB_MUTANTES_TRABAJOS; por omisión 8:
  con un tope de memoria, ver docs/contribuir.org). Cada uno en su copia,
  con sus puertos, y con los núcleos repartidos (`hilos_por_mutante`): cada Vitest y cada
  Playwright, con --maxWorkers / --workers de su parte, también la línea base.
- Cada resultado se imprime y se añade en el acto a .cache/mutantes/resultados-<lista>.jsonl: el
  veredicto, la prueba que lo mató y su mensaje, y los segundos de cada fase. Con --continuar, se
  saltan los que ya tienen un veredicto final con el mismo árbol (su huella SHA-256) y la misma
  entrada. Al final, los 10 más lentos y el tiempo de cada fase.
- El registro: un mutante que no sale MUERTO pierde su asesino en seguida (olvidar nunca hace
  saltarse nada); los MUERTO de la pasada se apuntan solo cuando acaba entera.
- Un fallo o un Ctrl-C para la pasada en seguida: no empieza ningún mutante más, las suites en curso
  reciben SIGTERM (y SIGKILL si siguen tras `GRACIA` segundos), y la foto se quita solo cuando los
  hilos han parado.
- Con --desde REF, solo los mutantes de lo que cambió desde REF (ver `elegir`): para ir rápido
  mientras se trabaja. Antes de cada pull request, la pasada entera (docs/contribuir.org).
"""
import hashlib
import json
import os
import re
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# nombre: (fichero, fragmento original, sustituto)
M = {
    # La revisión de documentos, lo de la revisión independiente: el plazo del cuerpo de una subida,
    # el Content-Length normalizado (bff-revisiones.test.ts) y la condición «aprobada» (revisiones.test.ts).
    "revisiones: la subida sin plazo": ("src/servicio/bff/pasarela-revisiones.ts",
        "        if (!res.headersSent) responderJson(res, 408);\n        arriba.destroy();\n        req.destroy();\n",
        ""),
    "revisiones: el Content-Length tal cual": ("src/servicio/bff/pasarela-revisiones.ts",
        '{ "Content-Length": String(Number(declarado)) }', '{ "Content-Length": declarado }'),
    "revisiones: la aprobada que no espera su PDF, en revisión": ("src/editor/revisiones.ts",
        '        ? "aprobada_sin_pdf"\n        : "aprobada";', '        ? "aprobada_sin_pdf"\n        : "en_revision";'),
    # Las omitidas por evento en el resumen del registro (registro.ts). Mata bff-registro.test.ts.
    # El id de sesión del demonio (Mae-Activity-Session, ADR-120 de MAE) en las líneas: solo con
    # su forma; «sin_respuesta» cuando no contestó; en cada relevo que lo ve (bff-registro.test.ts,
    # bff-revisiones.test.ts).
    "registro: el id del demonio sin mirar su forma": ("src/servicio/bff/registro.ts",
        "    sesion: typeof v === \"string\" && FORMA_SESION_DEMONIO.test(v) ? v : null,\n",
        "    sesion: typeof v === \"string\" ? v : null,\n"),
    "registro: el id del demonio no va a la línea": ("src/servicio/bff/registro.ts",
        "          sesion_demonio: e.demonio?.contesto === true ? e.demonio.sesion : null,\n",
        "          sesion_demonio: null,\n"),
    "registro: sin respuesta, como si contestara": ("src/servicio/bff/registro.ts",
        "                ? \"contesto\"\n                : \"sin_respuesta\",\n",
        "                ? \"contesto\"\n                : \"contesto\",\n"),
    "registro: la lectura, sin lo que dijo el demonio": ("src/servicio/bff/lector.ts",
        "  alContestar?.(r.headers);\n", ""),
    "registro: el acto, sin lo que dijo el demonio": ("src/servicio/bff/pasarela-revisiones.ts",
        "      vista.demonio = dichoDemonio(r.headers);\n      const trozos", "      const trozos"),
    "registro: el acto que no se contesta, sin decirlo": ("src/servicio/bff/pasarela-revisiones.ts",
        "vista: Vista): void => {\n    vista.demonio = SIN_RESPUESTA;\n", "vista: Vista): void => {\n"),
    "registro: la vinculación, sin lo que dijo el demonio": ("src/servicio/bff/pasarela.ts",
        "        vista.demonio = dichoDemonio(r.headers);\n", ""),
    "registro: el ticket, sin lo que dijo el demonio": ("src/servicio/bff/ws.ts",
        "        dicho = dichoDemonio(r.headers);\n        const trozos", "        const trozos"),
    "registro: el ticket que no se contesta, sin decirlo": ("src/servicio/bff/ws.ts",
        "      dicho = SIN_RESPUESTA;\n      arriba.on(\"timeout\"", "      arriba.on(\"timeout\""),
    "registro: la subida negada, sin lo que dijo el demonio": ("src/servicio/bff/ws.ts",
        "      dicho = dichoDemonio(r.headers);\n      aMedias.delete(arriba);\n      liberar();\n      r.resume();",
        "      aMedias.delete(arriba);\n      liberar();\n      r.resume();"),
    "registro: la subida que no se contesta, sin decirlo": ("src/servicio/bff/ws.ts",
        "    dicho = SIN_RESPUESTA;\n    aMedias.add(arriba);", "    aMedias.add(arriba);"),
    "registro: la conexión, con el id del ticket": ("src/servicio/bff/ws.ts",
        "      dicho = dichoDemonio(r.headers);\n      aMedias.delete(arriba);\n      liberar();\n      if (socket.destroyed)",
        "      aMedias.delete(arriba);\n      liberar();\n      if (socket.destroyed)"),
    "registro: la conexión cerrada, sin el id": ("src/servicio/bff/ws.ts",
        "      const deLaConexion = dicho;\n", "      const deLaConexion = null;\n"),
    # La descarga de un adjunto (GET/HEAD /_/kb/<kb>/blobs/<sha256>): sus guardas y sus cabeceras
    # (bff-revisiones.test.ts, «la descarga de un adjunto»).
    "descarga: cualquier método": ("src/servicio/bff/pasarela-revisiones.ts",
        "    if (req.method !== \"GET\" && req.method !== \"HEAD\") {\n", "    if (req.method === \"OPTIONS\") {\n"),
    "descarga: desde cualquier origen": ("src/servicio/bff/pasarela-revisiones.ts",
        "      (origen !== undefined && !origenes.has(origen)) ||\n", ""),
    "descarga: desde otro sitio (Sec-Fetch-Site)": ("src/servicio/bff/pasarela-revisiones.ts",
        "      (sitio !== undefined && sitio !== \"same-origin\") ||\n", ""),
    "descarga: sin X-Mae-Web": ("src/servicio/bff/pasarela-revisiones.ts",
        "      req.headers[\"x-mae-web\"] !== \"1\"\n", "      false\n"),
    "descarga: de cualquier tipo": ("src/servicio/bff/pasarela-revisiones.ts",
        "            tipo !== \"application/pdf\" ||\n", ""),
    "descarga: sin el tope que declara": ("src/servicio/bff/pasarela-revisiones.ts",
        " || Number(largo) > max))", "))"),
    "descarga: sin el tope al pasar": ("src/servicio/bff/pasarela-revisiones.ts",
        "            if (llevados > max) {", "            if (llevados > max * 1000) {"),
    "descarga: en la página, no como descarga": ("src/servicio/bff/pasarela-revisiones.ts",
        "`attachment; filename=\"${huella}.pdf\"`", "`inline; filename=\"${huella}.pdf\"`"),
    "descarga: sin el sandbox": ("src/servicio/bff/pasarela-revisiones.ts",
        "\"sandbox; default-src 'none'\"", "\"default-src 'none'\""),
    "descarga: cualquier huella": ("src/servicio/bff/pasarela-revisiones.ts",
        "!HUELLA.test(huella)", "huella === \"\""),
    "descarga: el demonio que no contesta, sin decirlo": ("src/servicio/bff/pasarela-revisiones.ts",
        "      vista.demonio = SIN_RESPUESTA;\n      /**", "      /**"),
    "descarga: sin tope de peticiones": ("src/servicio/bff/pasarela-revisiones.ts",
        "    if (!cubos.de(sesion.quien.sub).tomar()) {\n      responderJson(res, 429);\n      return;\n    }\n    const sub",
        "    if (false) {\n      responderJson(res, 429);\n      return;\n    }\n    const sub"),
    # «La cortada, como entera» sería equivalente: una respuesta destruida no acaba (writableFinished),
    # y el registro ya dice error.
    "descarga: se guarda en la caché": ("src/servicio/bff/pasarela-revisiones.ts",
        "\"Cache-Control\": \"private, no-store\",", "\"Cache-Control\": \"private, no-cache\","),
    "descarga: sin mirar la firma de un PDF": ("src/servicio/bff/pasarela-revisiones.ts",
        "if (!principio.subarray(0, FIRMA_PDF.length).equals(FIRMA_PDF)) {", "if (principio.length < 0) {"),
    "descarga: sin tope de descargas a la vez": ("src/servicio/bff/pasarela-revisiones.ts",
        "    if ((enCurso.get(sub) ?? 0) >= MAX_DESCARGAS_POR_PERSONA) {", "    if (false) {"),
    "descarga: sin plazo": ("src/servicio/bff/pasarela-revisiones.ts",
        "          const plazo = setTimeout(cortar, o.plazoDescargaMs ?? PLAZO_DESCARGA_MS);",
        "          const plazo = setTimeout(() => undefined, 0);"),
    # Las consultas del almacén (bff-pasarela.test.ts): kb/query.get, solo la de una revisión.
    "pasarela: kb/query.get sin mirar la revisión": ("src/servicio/bff/pasarela.ts",
        "  if (metodo !== \"kb/query.get\") return true;", "  return true;"),
    "pasarela: kb/query.get con una revisión vacía": ("src/servicio/bff/pasarela.ts",
        " &&\n    (params as Record<string, unknown>)[\"revision\"] !== \"\"", ""),
    "pasarela: kb/query.get con una revisión de cualquier tipo": ("src/servicio/bff/pasarela.ts",
        "typeof (params as Record<string, unknown>)[\"revision\"] === \"string\"",
        "(params as Record<string, unknown>)[\"revision\"] !== undefined"),
    # Adónde se va al entrar (MAE_WEB_INICIO): solo una ruta de este servidor (bff-configuracion.test.ts).
    "inicio: «//» o «/\\» como ruta propia": ("src/servicio/bff/volver.ts",
        "export const RUTA_PROPIA = /^\\/(?![/\\\\])[\\x21-\\x7e]*$/;",
        "export const RUTA_PROPIA = /^\\/[\\x21-\\x7e]*$/;"),
    "inicio: la configuración no lo mira": ("src/servicio/bff/configuracion.ts",
        "  if (inicio !== undefined && !RUTA_PROPIA.test(inicio))", "  if (false)"),
    "inicio: el servidor no lo mira": ("src/servicio/bff/servidor.ts",
        '  if (!RUTA_PROPIA.test(inicio)) throw new Error("inicio tiene que ser una ruta propia");', ""),
    # La presencia: a lo más un aviso por `minimo` (pestanas.test.ts, «entre dos avisos»).
    "presencia: sin el mínimo entre avisos": ("src/editor/despacho.ts",
        "    const espera = Math.max(0, this.ultimoAviso + this.tiempos.minimo - Date.now());",
        "    const espera = 0;"),
    # Por qué se acabó una sesión al renovar: sin el segundo factor, no «rechazada» (bff-registro.test.ts).
    "registro: sin segundo factor, como rechazada": ("src/editor/oidc.ts",
        "      throw new SinSesion(MENSAJE_SIN_SEGUNDO_FACTOR, \"sin_segundo_factor\");",
        "      throw new SinSesion(MENSAJE_SIN_SEGUNDO_FACTOR);"),
    "registro: el motivo de la renovación, siempre rechazada": ("src/servicio/sesion/sesiones.ts",
        "e instanceof SinSesion && e.motivo === \"sin_segundo_factor\"", "false"),
    # La KB de la URL (parametros.test.ts, kb-valida.spec.ts): solo un kb-id que el demonio acepta.
    "parámetros: cualquier KB": ("src/editor/parametros.ts",
        "export const esKbValida = (kb: string): boolean => KB_ID.test(kb);",
        "export const esKbValida = (kb: string): boolean => kb !== \"\";"),
    "parámetros: la página sigue con una KB que no vale": ("src/editor/parametros.ts",
        "    estado.textContent = \"KB no válida: revisa el enlace (solo minúsculas, cifras y «-»)\";\n  }\n  throw new KbNoValida();",
        "    estado.textContent = \"KB no válida: revisa el enlace (solo minúsculas, cifras y «-»)\";\n  }"),
    # La pista de la clave en la 404 (bff-lector.test.ts): solo sin ninguna KB, y solo con editor.
    "lector: la pista de la clave, a cualquiera": ("src/servicio/bff/lector.ts",
        "    return Array.isArray(j.result?.kbs) && j.result.kbs.length === 0;", "    return true;"),
    "lector: la pista de la clave, sin editor": ("src/servicio/bff/lector.ts",
        "    if (o.paginaClave !== undefined && (await sinNingunaKb(o, token))) {",
        "    if (await sinNingunaKb(o, token)) {"),
    "registro: las omitidas, sin decir de qué evento": ("src/servicio/bff/registro.ts",
        "      v.porEvento.set(evento, (v.porEvento.get(evento) ?? 0) + 1);\n", ""),
    # La vinculación en el registro de actividad: con la persona de la sesión vista, y sin ella las
    # negativas de antes (bff-registro.test.ts, «vinculacion»).
    "registro: la vinculación, sin la persona de la sesión": ("src/servicio/bff/pasarela.ts",
        "    vista.de = { id, quien: sesion.quien };\n", ""),
    "registro: la vinculación, solo con sesión": ("src/servicio/bff/pasarela.ts",
        '    if (req.url === "/_/identity/bind" && o.registro !== undefined) {\n      const registro = o.registro;',
        '    if (false) {\n      const registro = o.registro!;'),
    # La lista cerrada en componer(): una salida fuera de la lista es un error
    # de composición; mata pruebas/unidad/componer.test.ts («componer() y la lista cerrada»).
    "lista cerrada: componer() sin comprobar": ("src/mae-org/componer.ts",
        "  comprobarHtml(r.body);\n", ""),
    # El servicio de lectura, la capa de acceso: cada mecanismo, contra pruebas/unidad/servicio.test.ts
    # (el acceso por KB con dos KB, las cabeceras, el escapado, la lista cerrada).
    "servicio: autorizar deja leer cualquier KB": ("src/servicio/acceso.ts",
        'sesion.principal !== "" && this.permitidas.has(kb) ? this.almacenes.get(kb) : undefined;',
        'sesion.principal !== "" && true ? this.almacenes.get(kb) : undefined;'),
    "servicio: la portada nombra todas las KB": ("src/servicio/acceso.ts",
        "[...this.almacenes.keys()].filter((k) => this.permitidas.has(k)).sort()",
        "[...this.almacenes.keys()].sort()"),
    "servicio: la 404 repite la ruta": ("src/servicio/servidor.ts",
        "  responder(req, res, 404, NO_EXISTE);\n",
        "  responder(req, res, 404, carcasa(req.url ?? \"\", NO_EXISTE));\n"),
    "servicio: sin CSP": ("src/servicio/servidor.ts",
        '  "Content-Security-Policy":\n',
        '  "X-Sin-CSP":\n'),
    "servicio: el cuerpo sin la lista cerrada": ("src/servicio/html.ts",
        "  comprobarHtml(cuerpo);\n", ""),
    "servicio: sin escapar <": ("src/servicio/html.ts",
        '    .replace(/</g, "&lt;")\n', ""),
    "lista cerrada: el mensaje lleva el contenido": ("src/mae-org/lista-cerrada.ts",
        'throw new FueraDeLista("una etiqueta que no está en la lista");',
        "throw new FueraDeLista(`una etiqueta que no está en la lista: ${html.slice(i, i + 80)}`);"),
    "lista cerrada: el mensaje nombra la etiqueta desconocida": ("src/mae-org/lista-cerrada.ts",
        'throw new FueraDeLista("una etiqueta que no está en la lista");',
        "throw new FueraDeLista(`la etiqueta ${nombre}`);"),
    "lista cerrada: una entidad fuera de Unicode sin atrapar": ("src/mae-org/lista-cerrada.ts",
        "  try {\n    v = desescapar(crudo);\n  } catch {\n",
        "  v = desescapar(crudo);\n  if (v === \"\\u0000never\") {\n"),
    # El lector a través del servidor: qué llega al demonio con
    # el token de la persona, y qué no dice ninguna negativa. Matan pruebas/unidad/bff-rutas.test.ts
    # y bff-lector.test.ts (contra un demonio de prueba que apunta lo que le llega).
    "bff: la portada, sin su barra (la sonda del portador)": ("src/servicio/bff/rutas.ts",
        '(r.tipo === "portada" ? "/" : "")',
        '""'),
    # Los guiones del sitio (MAE #1002): solo los dos nombres, y servidos como guion solo si el demonio
    # dice lo mismo. Matan bff-rutas.test.ts y bff-lector.test.ts.
    "bff: un guion se sirve como hoja": ("src/servicio/bff/lector.ts",
        '      "Content-Type": `${tipoDeRecurso(r.nombre)}; charset=utf-8`,',
        '      "Content-Type": "text/css; charset=utf-8",'),
    "bff: no se mira el tipo que dice el demonio": ("src/servicio/bff/lector.ts",
        '      if (tipoDicho(d.cabeceras) !== tipoDeRecurso(r.nombre)) return { tipo: "fallo" };\n', ''),
    # Una página es HTML: la sonda del portador con las cabeceras de una página no pasa. Mata
    # bff-lector.test.ts (la portada contra un demonio de antes de #988).
    "bff: una página que no es HTML, servida como HTML": ("src/servicio/bff/lector.ts",
        '    !cabecerasFijadas(d.cabeceras, DE_PAGINA) ||\n    tipoDicho(d.cabeceras) !== tipo ||\n',
        '    !cabecerasFijadas(d.cabeceras, DE_PAGINA) ||\n'),
    # El explorador (MAE #1007): su ruta, reservada como id, y servido solo como JSON de verdad. Matan
    # bff-rutas.test.ts y bff-lector.test.ts.
    "bff: explorer.json, también un id de página": ("src/servicio/bff/rutas.ts",
        'new Set(["tags", "index.json", "explorer.json", "site"])', 'new Set(["tags", "index.json", "site"])'),
    "bff: el explorador, como el índice de etiquetas": ("src/servicio/bff/rutas.ts",
        '    if (partes[3] === "explorer.json") return { tipo: "explorador", kb };',
        '    if (partes[3] === "explorer.json") return { tipo: "etiquetas", kb };'),
    "bff: el explorador, servido como HTML": ("src/servicio/bff/lector.ts",
        '  const tipo = r.tipo === "explorador" ? "application/json" : "text/html";',
        '  const tipo = "text/html";'),
    "bff: el explorador, sin mirar que sea JSON": ("src/servicio/bff/lector.ts",
        '    (tipo === "application/json" && !esJson(d.cuerpo))', '    false'),
    "bff: el explorador, UTF-8 sin ser estricto": ("src/servicio/bff/lector.ts",
        'new TextDecoder("utf-8", { fatal: true })', 'new TextDecoder("utf-8", { fatal: false })'),
    "bff: el explorador, cualquier valor JSON": ("src/servicio/bff/lector.ts",
        '    return typeof v === "object" && v !== null && !Array.isArray(v);', '    return true;'),
    "bff: cualquier guion del sitio": ("src/servicio/bff/rutas.ts",
        "(?:router|prepaint)-[0-9a-f]{16}\\.js", "[a-z]+-[0-9a-f]{16}\\.js"),
    "bff: la hoja, de 16 a 64 cifras otra vez": ("src/servicio/bff/rutas.ts",
        "(?:palette|base)-[0-9a-f]{16}\\.css", "(?:palette|base)-[0-9a-f]{16,64}\\.css"),
    "bff: cualquier hoja del demonio, no solo palette y base": ("src/servicio/bff/rutas.ts",
        "(?:palette|base)-[0-9a-f]{16}\\.css", "[a-z]+-[0-9a-f]{16}\\.css"),
    "bff: la portada, con cualquier kb-id": ("src/servicio/bff/rutas.ts",
        '    if (kb === null || !esKbId(kb)) return null;\n    if (partes[3] === "explorer.json")',
        '    if (kb === null) return null;\n    if (partes[3] === "explorer.json")'),
    "bff: la ruta se descodifica antes de partirla": ("src/servicio/bff/rutas.ts",
        '  const partes = cruda.split("/");\n',
        '  const partes = decodeURIComponent(cruda).split("/");\n'),
    "bff: los tramos no se vuelven a codificar": ("src/servicio/bff/rutas.ts",
        'tramos(r).map(encodeURIComponent).join("/")',
        'tramos(r).join("/")'),
    # Los componentes del operador (MAE #1013): sus recursos, c-<32 cifras>.js|css, exactos y sin token;
    # sus páginas, kb/<kb-id>/site/<nombre>, como una página; «site», reservado como MAE compara los
    # reservados (en minúsculas ASCII y sin los puntos del final). Matan bff-rutas.test.ts y
    # bff-lector.test.ts.
    "bff: site, también un id de página": ("src/servicio/bff/rutas.ts",
        'new Set(["tags", "index.json", "explorer.json", "site"])', 'new Set(["tags", "index.json", "explorer.json"])'),
    "bff: los reservados, con mayúsculas": ("src/servicio/bff/rutas.ts",
        '.replace(/[A-Z]/g, (c) => c.toLowerCase())', ''),
    "bff: los reservados, con sus puntos del final": ("src/servicio/bff/rutas.ts",
        '  while (fin > 0 && id[fin - 1] === ".") fin--;\n', ''),
    "bff: el recurso de un componente, de 16 a 32 cifras": ("src/servicio/bff/rutas.ts",
        "c-[0-9a-f]{32}", "c-[0-9a-f]{16,32}"),
    "bff: el recurso de un componente, con mayúsculas": ("src/servicio/bff/rutas.ts",
        "c-[0-9a-f]{32}", "c-[0-9a-fA-F]{32}"),
    "bff: el recurso de un componente, de cualquier extensión": ("src/servicio/bff/rutas.ts",
        "c-[0-9a-f]{32}\\.(?:js|css)$/", "c-[0-9a-f]{32}\\.[a-z]+$/"),
    "bff: los recursos de los componentes, la 404": ("src/servicio/bff/lector.ts",
        '  if (r?.tipo === "hoja" || r?.tipo === "componente") {', '  if (r?.tipo === "hoja") {'),
    "bff: el nombre de una página de componente, con «%»": ("src/servicio/bff/rutas.ts",
        "[A-Za-z0-9._~-]{1,512}", "[A-Za-z0-9._~%-]{1,512}"),
    "bff: el nombre de una página de componente, de 513 bytes": ("src/servicio/bff/rutas.ts",
        "[A-Za-z0-9._~-]{1,512}", "[A-Za-z0-9._~-]{1,513}"),
    "bff: el nombre de una página de componente, todo puntos": ("src/servicio/bff/rutas.ts",
        "  return NOMBRE_SITIO.test(nombre) && !/^\\.+$/.test(nombre);", "  return NOMBRE_SITIO.test(nombre);"),
    "rutas: un componente sin anclar al principio": ("src/servicio/bff/rutas.ts",
        "const COMPONENTE = /^c-[0-9a-f]{32}\\.(?:js|css)$/;", "const COMPONENTE = /c-[0-9a-f]{32}\\.(?:js|css)$/;"),
    "rutas: el nombre de una página de componente con A-z": ("src/servicio/bff/rutas.ts",
        "const NOMBRE_SITIO = /^[A-Za-z0-9._~-]{1,512}$/;", "const NOMBRE_SITIO = /^[A-z0-9._~-]{1,512}$/;"),
    "bff: la página de un componente, con cualquier kb-id": ("src/servicio/bff/rutas.ts",
        "    if (kb === null || !esKbId(kb) || !esNombreDeSitio(nombre)) return null;",
        "    if (kb === null || !esNombreDeSitio(nombre)) return null;"),
    "bff: el tramo site, sin mirar mayúsculas": ("src/servicio/bff/rutas.ts",
        '  if (partes.length === 5 && partes[3] === "site") {',
        '  if (partes.length === 5 && partes[3]?.toLowerCase() === "site") {'),
    "bff: la página de un componente, sin su tramo site": ("src/servicio/bff/rutas.ts",
        '      return ["kb", r.kb, "site", r.nombre];', '      return ["kb", r.kb, r.nombre];'),
    # Los componentes del demonio del lector (desarrollo/demonio-lector.ts), solo con su opción: sin
    # ella, un componente que no carga pararía el demonio de todas las pruebas del lector. Matan
    # pruebas/unidad/demonio-lector.test.ts.
    "lector: los componentes, también sin la opción": ("desarrollo/demonio-lector.ts",
        '    ...(o.componentes === true\n      ? ["[oauth.site_components]"',
        '    ...(true\n      ? ["[oauth.site_components]"'),
    "lector: los componentes, en el directorio del demonio": ("desarrollo/demonio-lector.ts",
        '`"${KB_LECTOR}" = "${o.dir}/${DIR_COMPONENTES}"`', '`"${KB_LECTOR}" = "${o.dir}"`'),
    # El editor a través del servidor (ws.ts; ADR-0005, enmienda del 2026-11-21): el ticket y la
    # subida, cada guarda. Matan pruebas/unidad/bff-ws.test.ts (y
    # bff-sesion.test.ts, el aviso de alTerminar).
    # La guarda de las peticiones del editor (guardas.ts, la comparten ws.ts y pasarela.ts); y que
    # cada ruta la use, aparte.
    "guardas: desde cualquier origen": ("src/servicio/bff/guardas.ts",
        "    origenes.has(origen) &&\n", ""),
    "guardas: sin la cabecera propia": ("src/servicio/bff/guardas.ts",
        ' &&\n    req.headers["x-mae-web"] === "1"', ""),
    "guardas: desde otro sitio (Sec-Fetch-Site)": ("src/servicio/bff/guardas.ts",
        '    (sitio === undefined || sitio === "same-origin") &&\n', ""),
    "ws: el ticket, sin la guarda del editor": ("src/servicio/bff/ws.ts",
        "    if (origen === undefined || !desdeElEditor(req, origenes)) {", "    if (origen === undefined) {"),
    "ws: el ticket, sin el token de la persona": ("src/servicio/bff/ws.ts",
        "headers: { Authorization: `Bearer ${token}`, Origin: origen,", "headers: { Origin: origen,"),
    "ws: al navegador, todo lo que dijo el demonio": ("src/servicio/bff/ws.ts",
        "            contestar(200, { ticket: t, expires_in: exp });", "            contestar(200, j);"),
    "ws: sin tope de tickets": ("src/servicio/bff/ws.ts",
        "    if (!cubosTicket.de(sub).tomar()) {", "    if (false) {"),
    "ws: el ticket, con una respuesta cortada se queda colgado": ("src/servicio/bff/ws.ts",
        '        r.on("error", () => {\n          contestar(502);\n        });\n', ""),
    "ws: el 401 del demonio al dar el ticket, un 502": ("src/servicio/bff/ws.ts",
        "          if (r.statusCode === 401 || r.statusCode === 403) {", "          if (r.statusCode === 403) {"),
    "ws: la negativa del demonio al dar el ticket, un 502": ("src/servicio/bff/ws.ts",
        "          if (r.statusCode === 401 || r.statusCode === 403) {", "          if (r.statusCode === 401) {"),
    "ws: la negativa del demonio al dar el ticket, con todo su cuerpo": ("src/servicio/bff/ws.ts",
        "contestar(r.statusCode, tipoDeNegativa(Buffer.concat(trozos)));",
        'contestar(r.statusCode, JSON.parse(Buffer.concat(trozos).toString("utf8")) as unknown);'),
    "ws: la negativa del demonio, cualquier tipo": ("src/servicio/bff/ws.ts",
        '    return typeof k === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(k) ? { kind: k } : undefined;',
        '    return typeof k === "string" ? { kind: k } : undefined;'),
    "ws: la subida, desde cualquier origen": ("src/servicio/bff/ws.ts",
        "    if (origen === undefined || !origenes.has(origen)) {", "    if (origen === undefined) {"),
    "ws: la subida, sin ticket": ("src/servicio/bff/ws.ts",
        '      !TICKET.test(protocolos[1] ?? "")', "      false"),
    "ws: la cookie llega al demonio": ("src/servicio/bff/ws.ts",
        "      Origin: origen,\n    };", '      Origin: origen,\n      Cookie: req.headers.cookie ?? "",\n    };'),
    "ws: el tope por persona, uno más": ("src/servicio/bff/ws.ts",
        "(enCurso.get(sub) ?? 0) >= maxPorPersona) {", "(enCurso.get(sub) ?? 0) > maxPorPersona) {"),
    "ws: el sitio no se reserva al subir": ("src/servicio/bff/ws.ts",
        "    enCurso.set(sub, (enCurso.get(sub) ?? 0) + 1);\n", ""),
    "ws: la negativa del demonio, siempre 502": ("src/servicio/bff/ws.ts",
        "r.statusCode === 401 || r.statusCode === 403 ? r.statusCode : 502", "502"),
    "ws: el fin de la sesión no corta el socket": ("src/servicio/bff/ws.ts",
        "        if (acabada === id) cortar(CIERRE_SESION);", "        void acabada;"),
    "ws: sin tope de bytes": ("src/servicio/bff/ws.ts",
        "        if (!bytes.tomar(t.length)) {", "        if (false) {"),
    "guardas: el certificado del demonio, desde el entorno": ("src/servicio/bff/guardas.ts",
        "    rejectUnauthorized: true,\n", ""),
    # Lo que el editor pide al demonio por HTTP (pasarela.ts). Matan pruebas/unidad/bff-pasarela.test.ts;
    # que el servidor lo monte, bff-sesion.test.ts.
    "pasarela: GET también": ("src/servicio/bff/pasarela.ts",
        '    if (req.method !== "POST") {', "    if (false) {"),
    "pasarela: sin la guarda del editor": ("src/servicio/bff/pasarela.ts",
        "    if (origen === undefined || !desdeElEditor(req, origenes)) {", "    if (origen === undefined) {"),
    "pasarela: cualquier Content-Type": ("src/servicio/bff/pasarela.ts",
        '    if (!/^application\\/json\\s*(?:;|$)/i.test(req.headers["content-type"] ?? "")) {', "    if (false) {"),
    "pasarela: sin tope de peticiones": ("src/servicio/bff/pasarela.ts",
        "    if (!cubos.de(sesion.quien.sub).tomar()) {", "    if (false) {"),
    "pasarela: un tope para todos": ("src/servicio/bff/pasarela.ts",
        "    if (!cubos.de(sesion.quien.sub).tomar()) {", '    if (!cubos.de("").tomar()) {'),
    "pasarela: la identidad, con el tope de la consulta": ("src/servicio/bff/pasarela.ts",
        "const MAX_IDENTIDAD = 16 * 1024;", "const MAX_IDENTIDAD = 64 * 1024;"),
    "pasarela: lotes": ("src/servicio/bff/pasarela.ts",
        " && !Array.isArray(v)", ""),
    "pasarela: cualquier método": ("src/servicio/bff/pasarela.ts",
        '  if (typeof metodo !== "string" || !METODOS_CONSULTA.has(metodo)) return false;',
        '  if (typeof metodo !== "string") return false;'),
    "pasarela: sin token, sigue": ("src/servicio/bff/pasarela.ts",
        "      if (token === null) {", "      if (false) {"),
    "pasarela: el cuerpo, tal cual llegó": ("src/servicio/bff/pasarela.ts",
        "      const salida = Buffer.from(JSON.stringify(cuerpo));", "      const salida = crudo;"),
    "pasarela: sin el token de la persona": ("src/servicio/bff/pasarela.ts",
        "          Authorization: `Bearer ${token}`,\n", ""),
    "pasarela: sin el Origin": ("src/servicio/bff/pasarela.ts",
        "          Origin: origen,\n", ""),
    "pasarela: la respuesta, con cualquier Content-Type": ("src/servicio/bff/pasarela.ts",
        '            !/^application\\/json\\s*(?:;|$)/i.test(r.headers["content-type"] ?? "") ||\n', ""),
    "pasarela: las redirecciones pasan": ("src/servicio/bff/pasarela.ts",
        "            (estado >= 300 && estado < 400) ||\n", ""),
    "pasarela: sin tope de respuesta": ("src/servicio/bff/pasarela.ts",
        "          if (largo > MAX_RESPUESTA) {", "          if (false) {"),
    "pasarela: una respuesta cortada se queda colgada": ("src/servicio/bff/pasarela.ts",
        '        r.on("error", () => {\n          if (!res.headersSent) responderJson(res, 502);\n        });\n', ""),
    "pasarela: /_/yo, sin la cabecera propia": ("src/servicio/bff/pasarela.ts",
        '      req.headers["x-mae-web"] !== "1" ||\n      (sitio !== undefined && sitio !== "same-origin") ||',
        '      (sitio !== undefined && sitio !== "same-origin") ||'),
    "pasarela: /_/yo, desde otro sitio": ("src/servicio/bff/pasarela.ts",
        '      (sitio !== undefined && sitio !== "same-origin") ||\n      (origen !== undefined', "      (origen !== undefined"),
    "pasarela: /_/yo, con cualquier Origin": ("src/servicio/bff/pasarela.ts",
        " ||\n      (origen !== undefined && !origenes.has(origen))\n", "\n"),
    "pasarela: /_/yo, el emisor de la sesión no es el configurado": ("src/servicio/bff/pasarela.ts",
        "      iss: o.emisor,", '      iss: "",'),
    "guardas: sin Cross-Origin-Resource-Policy": ("src/servicio/bff/guardas.ts",
        '    "Cross-Origin-Resource-Policy": "same-origin",\n', ""),
    "servidor: sin la pasarela": ("src/servicio/bff/servidor.ts",
        "      if (pasarela?.atender(req, res) === true) return;\n", ""),
    "servidor: sin el ticket": ("src/servicio/bff/servidor.ts",
        "      if (ws?.ticket(req, res) === true) return;\n", ""),
    "servidor: la pasarela, sin la opción editor": ("src/servicio/bff/servidor.ts",
        "  const pasarela =\n    o.editor === undefined\n      ? null\n      : crearPasarela({\n          demonio: o.demonio,\n          emisor: o.sesiones.oidc.emisor,\n          audiencia: o.sesiones.oidc.audienciaDemonio,\n          origenes: o.editor.origenes,",
        "  const pasarela =\n    false\n      ? null\n      : crearPasarela({\n          demonio: o.demonio,\n          emisor: o.sesiones.oidc.emisor,\n          audiencia: o.sesiones.oidc.audienciaDemonio,\n          origenes: o.editor?.origenes ?? [],"),
    "sesiones: borrar no avisa": ("src/servicio/sesion/sesiones.ts",
        "    for (const f of this.oyentes) {", "    for (const f of [] as ((id: string) => void)[]) {"),
    "bff: la URL armada no se comprueba": ("src/servicio/bff/rutas.ts",
        '  if (u.origin !== origen.origin || u.pathname !== ruta || u.search !== "" || u.hash !== "")\n'
        '    throw new Error("la ruta al demonio no es la que se armó");\n'
        '  const partes = u.pathname.split("/").slice(1);\n'
        '  if (r.tipo === "portada" && partes.pop() !== "") throw new Error("la portada sin su barra");\n'
        '  for (const t of partes)\n'
        '    if (t === "." || t === ".." || t === "") throw new Error("un tramo vacío o de puntos");\n',
        '  const partes = u.pathname.split("/").slice(1);\n'),
    "bff: un kb-id con mayúsculas o _": ("src/servicio/bff/rutas.ts",
        "const KB_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;",
        "const KB_ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;"),
    "bff: tags e index.json como id": ("src/servicio/bff/rutas.ts",
        "    !esReservado(id) &&\n", ""),
    "bff: un id de 513 bytes": ("src/servicio/bff/rutas.ts",
        'Buffer.byteLength(id, "utf8") <= ID_MAX_BYTES &&',
        'Buffer.byteLength(id, "utf8") <= ID_MAX_BYTES + 1 &&'),
    "bff: un id con espacios o de dirección": ("src/servicio/bff/rutas.ts",
        "    !esReservado(id) &&\n    !FUERA_DE_ID.test(id)\n",
        "    !esReservado(id)\n"),
    "bff: la etiqueta se normaliza": ("src/servicio/bff/rutas.ts",
        '    const etiqueta = descodificar(partes[4] ?? "");\n',
        '    const etiqueta = descodificar(partes[4] ?? "")?.normalize("NFC") ?? null;\n'),
    "bff: las cabeceras no se comprueban": ("src/servicio/bff/cabeceras.ts",
        "  return Object.entries(esperadas).every(([k, v]) => h.get(k) === v);",
        "  return Object.entries(esperadas).length >= 0 || h.has(\"x\");"),
    "bff: se siguen las redirecciones": ("src/servicio/bff/lector.ts",
        '      redirect: "manual",\n      signal: AbortSignal.timeout(o.plazoMs ?? PLAZO_DEMONIO_MS),\n    });\n  } catch {\n    return null;',
        '      redirect: "follow",\n      signal: AbortSignal.timeout(o.plazoMs ?? PLAZO_DEMONIO_MS),\n    });\n  } catch {\n    return null;'),
    "bff: la hoja lleva el token de quien la pida": ("src/servicio/bff/lector.ts",
        "pedir({ ...o, maxBytes: MAX_BYTES_HOJA }, urlAlDemonio(o.demonio, r), null)",
        "pedir({ ...o, maxBytes: MAX_BYTES_HOJA }, urlAlDemonio(o.demonio, r), \"cookie\")"),
    "bff: sin sesión, una ruta /kb/ mal formada es la 404": ("src/servicio/bff/lector.ts",
        '  if (url.startsWith("/kb/")) {\n', "  if (r !== null) {\n"),
    "bff: la hoja admite HEAD": ("src/servicio/bff/lector.ts",
        '    if (req.method !== "GET") {\n', '    if (req.method !== "GET" && req.method !== "HEAD") {\n'),
    "bff: el demonio con ruta arranca": ("src/servicio/bff/lector.ts",
        'if (o.demonio.pathname !== "/" || o.demonio.search !== "" || o.demonio.hash !== "")',
        'if (o.demonio.search !== "" || o.demonio.hash !== "")'),
    "bff: sin sesión se pregunta al demonio": ("src/servicio/bff/lector.ts",
        "    token = sesion === null ? null : await sesion.token();\n",
        '    token = sesion === null ? "" : await sesion.token();\n'),
    "bff: un 401 del demonio no es como sin sesión": ("src/servicio/bff/lector.ts",
        "  if (d.estado === 401) {\n", "  if (d.estado === 401 && false) {\n"),
    "bff: la 404 del demonio pasa tal cual": ("src/servicio/bff/lector.ts",
        "  if (d.estado === 404 && cabecerasFijadas(d.cabeceras, DE_PAGINA)) {\n    await noExisteParaLaPersona();\n",
        "  if (d.estado === 404 && cabecerasFijadas(d.cabeceras, DE_PAGINA)) {\n"
        "    enviar(req, res, 404, { ...PROPIAS, \"Content-Type\": \"text/html; charset=utf-8\" }, d.cuerpo);\n"),
    "bff: pasan las cabeceras del demonio": ("src/servicio/bff/lector.ts",
        '      Vary: "Cookie",\n      "Content-Type": `${tipo}; charset=utf-8`,\n    },\n    d.cuerpo,\n',
        '      Vary: "Cookie",\n      "Content-Type": `${tipo}; charset=utf-8`,\n      ...Object.fromEntries(d.cabeceras),\n    },\n    d.cuerpo,\n'),
    "bff: el 403 de la puerta de grupo, un fallo (502) y no la 404": ("src/servicio/bff/lector.ts",
        '  if (d.estado === 403 && esPuertaDeGrupo(d.cabeceras, d.cuerpo)) {\n    await noExisteParaLaPersona();\n',
        '  if (d.estado === 403 && esPuertaDeGrupo(d.cabeceras, d.cuerpo)) {\n    fallo(req, res);\n'),
    "bff: todo 403, la 404 (también el de un proxy)": ("src/servicio/bff/lector.ts",
        '  if (d.estado === 403 && esPuertaDeGrupo(d.cabeceras, d.cuerpo)) {\n',
        '  if (d.estado === 403) {\n'),
    "bff: la puerta de grupo, por el kind sin mirar el error": ("src/servicio/bff/lector.ts",
        '    return o["error"] === "insufficient_scope" && o["kind"] === "group_required";\n',
        '    return o["kind"] === "group_required";\n'),
    "bff: la puerta de grupo, por el error sin mirar el kind": ("src/servicio/bff/lector.ts",
        '    return o["error"] === "insufficient_scope" && o["kind"] === "group_required";\n',
        '    return o["error"] === "insufficient_scope";\n'),
    "bff: la puerta de grupo, por el error sin mirar el tipo": ("src/servicio/bff/lector.ts",
        '  if (!/^application\\/json\\s*(?:;|$)/i.test(cabeceras.get("content-type") ?? "")) return false;\n',
        ''),
    # La sesión del servidor (ADR-0005, enmienda del 2026-11-21): la entrada, los plazos, salir y el
    # cliente confidencial. Matan pruebas/unidad/bff-sesion.test.ts y oidc.test.ts.
    "sesión: la sesión hereda el id de la entrada (fijación)": ("src/servicio/sesion/sesiones.ts",
        "    const id = nuevoId();\n    const ahora = this.ahora();\n",
        "    const id = idEntrada;\n    const ahora = this.ahora();\n"),
    "sesión: sin plazo de inactividad": ("src/servicio/sesion/sesiones.ts",
        '    if (ahora - r.ultima > INACTIVA_MS) return "inactividad";\n', ""),
    "sesión: sin plazo máximo": ("src/servicio/sesion/sesiones.ts",
        '    if (ahora - r.creada > MAXIMA_MS) return "maximo";\n', ""),
    "sesión: la caducada no se revoca": ("src/servicio/sesion/sesiones.ts",
        "    void r.oidc.salir().catch(() => undefined);\n", ""),
    "sesión: el CSRF no se compara": ("src/servicio/sesion/sesiones.ts",
        "    return a.length === b.length && timingSafeEqual(a, b);\n",
        "    return a.length >= 0 && b.length >= 0;\n"),
    "sesión: una renovación que no vale no borra la sesión": ("src/servicio/sesion/sesiones.ts",
        "              this.borrar(id);\n            }\n            return null;\n",
        "            }\n            return null;\n"),
    # Entrar en la misma pestaña y de vuelta a la página (ADR-0005, enmienda del 2026-11-27):
    # bff-volver.test.ts, bff-sesion.test.ts, bff-estaticos.test.ts, bff-lector.test.ts, sesion.test.ts,
    # sesion-servidor.test.ts y pestanas.test.ts.
    "volver: lo que llegó, no su forma canónica": ("src/servicio/bff/volver.ts",
        "  return canonica;\n}",
        "  return a;\n}"),
    "volver: sin tope de largo": ("src/servicio/bff/volver.ts",
        "if (a.length === 0 || a.length > VOLVER_MAX) return null;",
        "if (a.length === 0) return null;"),
    "volver: con consulta o ancla": ("src/servicio/bff/volver.ts",
        " || a.includes(\"?\") || a.includes(\"#\")) return null;",
        ") return null;"),
    "volver: lo que mueve el analizador de URL": ("src/servicio/bff/volver.ts",
        "  if (u.origin !== \"http://x\" || u.pathname !== canonica || u.search !== \"\" || u.hash !== \"\")\n    return null;\n",
        ""),
    "volver: cualquier ruta del lector, no solo sus páginas": ("src/servicio/bff/volver.ts",
        "if (r !== null && PAGINAS_DEL_LECTOR.has(r.tipo))",
        "if (r !== null)"),
    "volver: rutas del editor aunque el servidor no lo sirva": ("src/servicio/bff/servidor.ts",
        "sirveEditor ? { editor: rutaDelEditor } : {}",
        "{ editor: rutaDelEditor }"),
    "entrar: la vuelta sin comprobar": ("src/servicio/sesion/rutas.ts",
        "const volver = a === null ? null : (o.volverA?.(a) ?? null);",
        "const volver = a;"),
    "vuelta: el ?a= de la vuelta cuenta": ("src/servicio/sesion/rutas.ts",
        "const destino = r.volver ?? o.inicio;",
        "const destino = u.searchParams.get(\"a\") ?? r.volver ?? o.inicio;"),
    "vuelta: siempre a la de inicio": ("src/servicio/sesion/rutas.ts",
        "const destino = r.volver ?? o.inicio;",
        "const destino = o.inicio;"),
    "estáticos: la página del editor sin sesión": ("src/servicio/bff/estaticos.ts",
        "if (segunSesion && !conSesion(req)) {",
        "if (false) {"),
    "estáticos: a entrar aun con sesión": ("src/servicio/bff/estaticos.ts",
        "if (segunSesion && !conSesion(req)) {",
        "if (segunSesion) {"),
    "estáticos: la redirección se puede guardar": ("src/servicio/bff/estaticos.ts",
        "          \"Cache-Control\": \"private, no-store\",\n",
        "          \"Cache-Control\": \"no-cache\",\n"),
    "estáticos: la página, sin Vary: Cookie": ("src/servicio/bff/estaticos.ts",
        "        ...(segunSesion ? { Vary: \"Cookie\" } : {}),\n",
        ""),
    "lector: un 401 con sesión, a entrar (el bucle)": ("src/servicio/bff/lector.ts",
        "Location: o.sesion }",
        "Location: o.entrar }"),
    "lector: sin sesión, sin vuelta": ("src/servicio/bff/lector.ts",
        "const volver = r === null ? null : volverA(rutaDelLector(r));",
        "const volver = null;"),
    "entrar: en la pestaña aun con cambios sin mandar": ("src/editor/sesion.ts",
        "    if (!pendiente) {\n      location.assign(u.href);",
        "    if (true) {\n      location.assign(u.href);"),
    "entrar: una URL de otro origen": ("src/editor/sesion.ts",
        "    if (u?.origin !== location.origin) {",
        "    if (u === undefined) {"),
    "entrar: la ventana de entrar, con su opener": ("src/editor/sesion.ts",
        "    v.opener = null;\n",
        ""),
    "entrar: la ventana de entrar no se cierra": ("src/editor/sesion.ts",
        "          this.ventanaEntrar.close();\n",
        ""),
    "entrar: sin cambios sin mandar, siempre": ("src/editor/sesion.ts",
        "pendiente: this.hayPendiente() });",
        "pendiente: false });"),
    "entrar: sin saberlo, que no hay cambios": ("src/editor/sesion.ts",
        "hayPendiente: () => boolean = () => true;",
        "hayPendiente: () => boolean = () => false;"),
    "entrar: la URL sin la vuelta": ("src/editor/sesion-servidor.ts",
        "    if (volver !== undefined) u.searchParams.set(\"a\", volver);\n",
        ""),
    "proveedor: nunca hay cambios sin mandar": ("src/editor/proveedor.ts",
        "    for (const n of this.nodos.values()) if (n.hayPendiente) return true;\n",
        ""),
    "despacho: nunca hay cambios sin mandar": ("src/editor/despacho.ts",
        "    return this.proveedor?.hayPendiente ?? false;",
        "    return false;"),
    # La clave para editar en el SharedWorker y la firma de cada edición (ADR-0017, enmienda del
    # 2026-11-21): llavero.test.ts, editor.test.ts, sesion-servidor.test.ts, bff-configuracion.test.ts.
    # La copia recordada en este dispositivo (ADR-0017, enmienda del 2026-11-28): solo si se pide
    # (src/editor/clave-trabajador.ts: pruebas/unidad/llavero.test.ts).
    "copias: se recuerda la de otra clave": ("src/editor/clave-trabajador.ts",
        '    if (vinculada !== undefined && vinculada !== "" && huella !== vinculada)\n',
        "    if (false)\n"),
    "copias: se recuerda sin pedirlo": ("src/editor/clave-trabajador.ts",
        "        if (m.recordar === true) {",
        "        if (true) {"),
    # Las lecturas por la sesión (el historial): solo las permitidas, y de la KB de la sesión
    # (src/editor/proveedor.ts: pruebas/unidad/pestanas.test.ts).
    # Crear una página: primero el contenido, después el alta (ADR-036, enmienda 2, de MAE;
    # pruebas/unidad/pestanas.test.ts).
    "paginas: el alta antes que el contenido": ("src/editor/proveedor.ts",
        '    await this.pedir("kb/node_update", { ...cabecera, kb_id: this.op.kb, node_id: id, update });\n    await this.pedirLista(id, "add", titulo);',
        '    await this.pedirLista(id, "add", titulo);\n    await this.pedir("kb/node_update", { ...cabecera, kb_id: this.op.kb, node_id: id, update });'),
    # La petición de página de una pestaña (src/editor/despacho.ts: pruebas/unidad/pestanas.test.ts):
    # cada acción por su nombre (nunca un borrado por omisión), y borrada, su título ya no se lista.
    # Restaurar una versión (ADR-116 P4 de MAE; src/editor/{proveedor,despacho,llavero,vista-historial}.ts:
    # pruebas/unidad/pestanas.test.ts, llavero.test.ts y pruebas/navegador/historial.spec.ts): firmada siempre,
    # con lo que la pestaña pide comprobado, y sobre la última versión vista.
    "restaurar: sin firma sale igual": ("src/editor/proveedor.ts",
        '    if (signed === null)\n      throw new SinClaveAbierta("abre tu clave: restaurar una versión va firmado");\n',
        ""),
    "restaurar: cualquier versión": ("src/editor/despacho.ts",
        "          m.seq >= m.baseSeq\n",
        "          false\n"),
    "restaurar: la base no es la última vista": ("src/editor/vista-historial.ts",
        "cliente.restoreVersion(nodo, seq, latest)",
        "cliente.restoreVersion(nodo, seq, latest + 1)"),
    # (Antes «restaura sin clave», que quitaba el primer if: equivalente, caducada() ya da true sin
    # clave; ese if está para que TypeScript sepa que hay clave. Lo que importa es el tope.)
    "llavero: restaura pasado el tope": ("src/editor/llavero.ts",
        "  signRollback(o: RollbackToSign): SignedRollbackOp | null {\n    if (!this.abierta) return null;\n    if (this.caducada()) return null;\n",
        "  signRollback(o: RollbackToSign): SignedRollbackOp | null {\n    if (!this.abierta) return null;\n"),
    "paginas: una acción desconocida borra": ("src/editor/despacho.ts",
        '              : m.accion === "borrar" && texto(m.nodo)\n',
        '              : texto(m.nodo)\n'),
    "paginas: el título pendiente no sale al volver la conexión": ("src/editor/despacho.ts",
        "            if (volvio)\n              for (const n of [...this.titulosPorListar.keys()]) this.listarTituloLuego(n, 0);\n",
        ""),
    "paginas: el índice no se refresca tras cambiar la lista": ("src/editor/proveedor.ts",
        "    // (el flujo 14). Con una petición en vuelo, otra al acabar (refrescarTitulos).\n    void this.refrescarTitulos();\n",
        "    // (el flujo 14). Con una petición en vuelo, otra al acabar (refrescarTitulos).\n"),
    "paginas: borrar no olvida el título por listar": ("src/editor/despacho.ts",
        "                    this.olvidarTituloPorListar(m.nodo);\n",
        ""),
    "lecturas: cualquier método": ("src/editor/proveedor.ts",
        "    if (!LECTURAS_POR_SESION.has(metodo))\n",
        "    if (false)\n"),
    "lecturas: sin el grafo de la KB": ("src/editor/mensajes.ts",
        '  "kb/query.graph",\n',
        ""),
    "lecturas: sin la búsqueda de la KB": ("src/editor/mensajes.ts",
        '  "kb/query.search",\n',
        ""),
    "lecturas: la KB de la pestaña": ("src/editor/proveedor.ts",
        "    return this.pedir(metodo, { ...params, kb_id: this.op.kb }, false);",
        "    return this.pedir(metodo, { kb_id: this.op.kb, ...params }, false);"),
    "llavero: la de otra cuenta se queda": ("src/editor/llavero.ts",
        'if (p === undefined || p === "" || info.fingerprint !== p) {',
        "if (false) {"),
    "llavero: sin principal se queda": ("src/editor/llavero.ts",
        'if (p === undefined || p === "" || info.fingerprint !== p) {',
        'if (p !== undefined && p !== "" && info.fingerprint !== p) {'),
    "llavero: olvidar sin forget": ("src/editor/llavero.ts",
        "      a.cripto.forget(a.info.key);\n",
        ""),
    "llavero: olvidar sin dispose": ("src/editor/llavero.ts",
        "      a.cripto.dispose();\n",
        ""),
    "llavero: sin tope de inactividad": ("src/editor/llavero.ts",
        "if (t - a.ultimaEdicion >= this.inactividadMs) {",
        "if (false) {"),
    "llavero: sin tope de doce horas": ("src/editor/llavero.ts",
        "if (t - a.desde >= this.totalMs) {",
        "if (false) {"),
    "llavero: editar no cuenta": ("src/editor/llavero.ts",
        "    this.abierta.ultimaEdicion = this.ahora();\n",
        ""),
    "llavero: firma pasado el tope": ("src/editor/llavero.ts",
        "  firmar(o: OperacionPorFirmar): ContentOpHeader | null {\n    if (!this.abierta) return null;\n    if (this.caducada()) return null;\n",
        "  firmar(o: OperacionPorFirmar): ContentOpHeader | null {\n    if (!this.abierta) return null;\n"),
    "llavero: firma la lista pasado el tope": ("src/editor/llavero.ts",
        "  firmarManifiesto(o: ManifiestoPorFirmar): SignedManifestOp | null {\n    if (!this.abierta) return null;\n    if (this.caducada()) return null;\n",
        "  firmarManifiesto(o: ManifiestoPorFirmar): SignedManifestOp | null {\n    if (!this.abierta) return null;\n"),
    "llavero: otro principal no la olvida": ("src/editor/llavero.ts",
        "this.olvidar(\"principal\");",
        "undefined;"),
    "llavero: olvidar mientras se abre no la anula": ("src/editor/llavero.ts",
        "    if (gen !== this.generacion) {",
        "    if (false) {"),
    "clave: una copia enorme se intenta": ("src/editor/clave-trabajador.ts",
        'if (copia === "" || copia.length > MAX_COPIA || frase === "") {',
        'if (copia === "" || frase === "") {'),
    "firma: sin la clave sale sin firmar": ("src/editor/proveedor.ts",
        "      if (h === null) {",
        "      if (false) {"),
    "firma: sale sin la cabecera": ("src/editor/proveedor.ts",
        "      ...cabecera,\n      kb_id: this.op.kb,\n      node_id: nodoId,\n",
        "      kb_id: this.op.kb,\n      node_id: nodoId,\n"),
    "firma: se firma aunque la KB no firme": ("src/editor/proveedor.ts",
        "if (firma?.debe() === true) {",
        "if (firma !== undefined) {"),
    "firma: base_sv de después del cambio": ("src/editor/nodo.ts",
        "      if (tr.origin === ORIGEN_LOCAL) this.svDeLaTransaccion = Y.encodeStateVector(doc);\n",
        ""),
    "firma: sin saber /_/yo, sin firmar": ("src/editor/sesion-servidor.ts",
        "return this.firmaEn(kb) ?? true;",
        "return this.firmaEn(kb) ?? false;"),
    "firma: MAE_WEB_FIRMAR_KBS sin el editor": ("src/servicio/bff/configuracion.ts",
        "    if (construccion === undefined) problemas.push(`${V.firmar}: solo con ${V.editor}`);\n",
        ""),
    "llavero: abrir otra no dice que cerró la de antes": ("src/editor/llavero.ts",
        "      this.motivo = undefined;\n      this.avisar();\n    }",
        "      this.motivo = undefined;\n    }"),
    "tickets: un 401 del servidor no avisa": ("src/editor/transporte-c.ts",
        "if (e instanceof SinSesionDelServidor || e instanceof SesionRechazada) alAcabar();",
        "if (e instanceof SesionRechazada) alAcabar();"),
    "proveedor: terminar no avisa a la firma": ("src/editor/proveedor.ts",
        "    this.op.firma?.alTerminar?.();\n",
        ""),
    "firma: sin «firmar» en /_/yo, en ninguna": ("src/editor/sesion-servidor.ts",
        "return this.yo?.firmar === undefined ? undefined : this.yo.firmar.includes(kb);",
        "return this.yo === undefined ? undefined : (this.yo.firmar ?? []).includes(kb);"),
    # Trusted Types en el editor (ADR-0017, enmienda del 2026-11-21): confianza.test.ts, bff-estaticos.test.ts.
    "tt: la CSP sin Trusted Types": ("src/servicio/bff/estaticos.ts",
        "; require-trusted-types-for 'script'; \" +\n  \"trusted-types default mae-web-vista-previa\";",
        "\";"),
    # La política de Lit (Web Awesome, 29/11): admitida sin 'allow-duplicates' (confianza.test.ts).
    "tt: la de Lit, con allow-duplicates": ("src/servicio/bff/estaticos.ts",
        "export const CSP_CARCASA = `${CSP_EDITOR} lit-html`;",
        "export const CSP_CARCASA = `${CSP_EDITOR} lit-html 'allow-duplicates'`;"),
    # Solo la carcasa admite la de Lit: en la clave nadie la crea.
    "tt: la de Lit, también en la clave": ("src/servicio/bff/estaticos.ts",
        '"Content-Security-Policy": pagina === PAGINA_CARCASA ? CSP_CARCASA : CSP_EDITOR,',
        '"Content-Security-Policy": CSP_CARCASA,'),
    "tt: un guion de cualquier origen": ("src/editor/confianza.ts",
        "  return (u.protocol === \"https:\" || u.protocol === \"http:\") && u.origin === b.origin;",
        "  return true;"),
    "sesión: salir sin mirar el Origin": ("src/servicio/sesion/rutas.ts",
        "  return req.headers.origin === origen;\n",
        "  return origen !== \"\";\n"),
    "sesión: Sec-Fetch-Site no cuenta": ("src/servicio/sesion/rutas.ts",
        '  if (sitio !== undefined && sitio !== "same-origin") return false;\n', ""),
    "sesión: una cookie repetida se toma": ("src/servicio/sesion/rutas.ts",
        "  return vistos.length === 1 ? (vistos[0] ?? null) : null;\n",
        "  return vistos[0] ?? null;\n"),
    "sesión: la cookie de sesión, Lax": ("src/servicio/sesion/rutas.ts",
        "${atributos}; SameSite=Strict`;",
        "${atributos}; SameSite=Lax`;"),
    "sesión: la página de salir, con no-referrer (Origin: null)": ("src/servicio/sesion/rutas.ts",
        '        "Referrer-Policy": REFERRER_CON_FORMULARIO,\n', ""),
    "sesión: salir redirige al proveedor (form-action la corta)": ("src/servicio/sesion/rutas.ts",
        '      200,\n      { "Set-Cookie": quitarSesion },\n',
        '      salida === undefined ? 200 : 303,\n'
        '      { "Set-Cookie": quitarSesion, ...(salida === undefined ? {} : { Location: salida }) },\n'),
    "sesión: el servidor, sin TLS aunque se pida": ("src/servicio/bff/servidor.ts",
        "o.tls === undefined ? createServer(atender) : createServerTls(o.tls, atender)",
        "createServer(atender)"),
    "sesión: con TLS y un origen http": ("src/servicio/bff/servidor.ts",
        '  if (o.tls !== undefined && origen.protocol !== "https:")\n', "  if (false)\n"),
    "sesión: el servidor arranca con la vuelta de otro": ("src/servicio/bff/servidor.ts",
        "  if (o.sesiones.oidc.vuelta !== `${o.origen}/_/vuelta`)\n",
        "  if (o.sesiones.oidc.vuelta === \"\")\n"),
    "sesión: una vuelta falsa gasta la entrada": ("src/servicio/sesion/sesiones.ts",
        "    if (vuelta.state !== e.state)\n"
        '      return { mensaje: "Esta vuelta no es de tu entrada.", motivo: "otra_vuelta" };\n'
        "    this.entradas.delete(idEntrada);\n",
        "    this.entradas.delete(idEntrada);\n"
        "    if (vuelta.state !== e.state)\n"
        '      return { mensaje: "Esta vuelta no es de tu entrada.", motivo: "otra_vuelta" };\n'),
    "sesión: las entradas llenas echan a otra": ("src/servicio/sesion/sesiones.ts",
        "    if (this.entradas.size >= (this.o.maxEntradas ?? 1000)) throw new Lleno();\n",
        "    if (this.entradas.size >= (this.o.maxEntradas ?? 1000))\n"
        '      this.entradas.delete(this.entradas.keys().next().value ?? "");\n'),
    "sesión: sin tope por persona": ("src/servicio/sesion/sesiones.ts",
        '    if (suyas.length >= MAX_POR_PERSONA) this.terminar(this.menosActiva(suyas), "tope");\n', ""),
    "sesión: lleno, sale la más vieja y no la de menos actividad": ("src/servicio/sesion/sesiones.ts",
        '    if (this.sesiones.size >= max) this.terminar(this.menosActiva([...this.sesiones]), "tope");\n',
        '    if (this.sesiones.size >= max) this.terminar(this.sesiones.keys().next().value ?? "", "tope");\n'),
    # El registro de actividad (src/servicio/bff/registro.ts): lo que nunca va a
    # una línea, X-Forwarded-For solo con la opción, y cada evento anotado. Matan
    # pruebas/unidad/bff-registro.test.ts y bff-configuracion.test.ts.
    "registro: el id de la sesión, sin huella": ("src/servicio/bff/registro.ts",
        "? null : huellaSesion(e.sesion),", "? null : e.sesion,"),
    "registro: X-Forwarded-For sin la opción": ("src/servicio/bff/registro.ts",
        "? null : ipDe(e.req, o.proxies);", "? null : ipDe(e.req, Math.max(1, o.proxies));"),
    "registro: X-Forwarded-For, el primer salto (el que manda el cliente)": ("src/servicio/bff/registro.ts",
        '  const ip = saltos[saltos.length - proxies] ?? "";\n', '  const ip = saltos[0] ?? "";\n'),
    "registro: dos escrituras por línea": ("src/servicio/bff/registro.ts",
        "      if (escribir(`${enUnaLinea(linea)}\\n`) === false) perdidas++;\n",
        "      if ([escribir(enUnaLinea(linea)), escribir(\"\\n\")].includes(false)) perdidas++;\n"),
    "registro: la entrada, sin anotar": ("src/servicio/sesion/rutas.ts",
        '    o.registro?.anotar({\n      evento: "entrada",\n',
        '    void ({\n      evento: "entrada",\n'),
    "registro: la salida, sin anotar": ("src/servicio/sesion/rutas.ts",
        '    o.registro?.anotar({\n      evento: "salida",\n',
        '    void ({\n      evento: "salida",\n'),
    "registro: la caducidad, sin anotar": ("src/servicio/sesion/sesiones.ts",
        '    this.o.registro?.anotar({ evento: "sesion_caducada", sesion: id, quien: r.quien, motivo });\n',
        ""),
    "registro: la renovación fallida, sin anotar": ("src/servicio/sesion/sesiones.ts",
        '              this.o.registro?.anotar({\n                evento: "renovacion_fallida",\n',
        '              void ({\n                evento: "renovacion_fallida",\n'),
    "registro: el token de la persona, en la lectura": ("src/servicio/bff/lector.ts",
        "      ...leida(r),\n      resultado,\n",
        "      ...leida(r),\n      objeto: token,\n      resultado,\n"),
    "registro: la consulta, en la lectura": ("src/servicio/bff/lector.ts",
        "      kb: r.kb,\n      ...leida(r),\n",
        '      kb: req.url ?? "",\n      ...leida(r),\n'),
    "registro: el nombre de la etiqueta, en la lectura": ("src/servicio/bff/lector.ts",
        '      return { pagina: "etiqueta", objeto: null };\n',
        '      return { pagina: "etiqueta", objeto: r.etiqueta };\n'),
    "registro: la conexión del editor, sin anotar al cerrar": ("src/servicio/bff/ws.ts",
        '        o.registro?.anotar({\n          evento: "edicion_conexion",\n          fase: "cerrada",\n',
        '        void ({\n          evento: "edicion_conexion",\n          fase: "cerrada",\n'),
    "registro: la vinculación, sin anotar": ("src/servicio/bff/pasarela.ts",
        '        registro.anotar({\n          evento: "vinculacion",\n',
        '        void ({\n          evento: "vinculacion",\n'),
    "registro: apagado salvo que se pida": ("src/servicio/bff/configuracion.ts",
        '    ...(registro === "0" ? {} : { registro: { version, proxies } }),',
        '    ...(registro !== "1" ? {} : { registro: { version, proxies } }),'),
    # Lo que no llega a hacerse también va al registro, y el registro no tumba al servidor ni se deja
    # llenar sin entrar. Matan pruebas/unidad/bff-registro.test.ts.
    "registro: el ticket, sin anotar": ("src/servicio/bff/ws.ts",
        '      o.registro?.anotar({\n        evento: "edicion_ticket",\n',
        '      void ({\n        evento: "edicion_ticket",\n'),
    "registro: la subida rechazada, sin anotar": ("src/servicio/bff/ws.ts",
        '      o.registro?.anotar({\n        evento: "edicion_conexion",\n        fase: "rechazada",\n',
        '      void ({\n        evento: "edicion_conexion",\n        fase: "rechazada",\n'),
    "registro: la subida que el demonio corta, sin anotar": ("src/servicio/bff/ws.ts",
        "      console.error(`servidor: /ws del demonio: ${e.name}`);\n      negarla(502);\n",
        "      console.error(`servidor: /ws del demonio: ${e.name}`);\n      negar(socket, 502);\n"),
    "registro: la salida negada, sin anotar": ("src/servicio/sesion/rutas.ts",
        '      o.registro?.anotar({ evento: "salida", req, resultado: "denegado", estado });\n', ""),
    "registro: la renovación con error, sin anotar": ("src/servicio/sesion/sesiones.ts",
        '          this.o.registro?.anotar({\n            evento: "renovacion_fallida",\n            motivo: "error",\n',
        '          void ({\n            evento: "renovacion_fallida",\n            motivo: "error",\n'),
    "lector: la renovación con error, un 500 y no un 502": ("src/servicio/bff/lector.ts",
        "    fallo(req, res);\n    return;\n  }\n  if (token === null) {\n",
        '    throw new Error("renovación");\n  }\n  if (token === null) {\n'),
    "registro: sin segundo factor, sin quién": ("src/servicio/sesion/rutas.ts",
        "        quien: r.quien ?? null,\n", ""),
    "registro: la salida estándar sin oyente de error": ("src/servicio/bff/registro.ts",
        '  d.on("error", (e) => {\n',
        '  ((_: string, f: (e: Error) => void) => f)("error", (e) => {\n'),
    "registro: la cola sin tope": ("src/servicio/bff/registro.ts",
        '    if (d.writableLength + Buffer.byteLength(linea, "utf8") > tope) return false;\n', ""),
    "registro: sin tope de líneas sin persona": ("src/servicio/bff/registro.ts",
        "        if (q === null && !admitir(ip, t, e.evento)) return;\n", ""),
    "sesión: el CSRF de una caducada vale": ("src/servicio/sesion/sesiones.ts",
        "    if (r === undefined || ahora - r.ultima > INACTIVA_MS || ahora - r.creada > MAXIMA_MS)\n",
        "    if (r === undefined || ahora < 0)\n"),
    "oidc: cada sesión pide su descubrimiento": ("src/editor/oidc.ts",
        "    this.cache = d.cache ?? new CacheOidc();\n", "    this.cache = new CacheOidc();\n"),
    "oidc: el secreto en el cuerpo": ("src/editor/oidc.ts",
        "    return this.c.secreto === undefined ? { client_id: this.c.cliente } : {};\n",
        "    return this.c.secreto === undefined\n      ? { client_id: this.c.cliente }\n"
        "      : { client_id: this.c.cliente, client_secret: this.c.secreto };\n"),
    "oidc: el token de acceso se reutiliza siempre": ("src/editor/oidc.ts",
        "(!t.dado || this.c.reutilizarAcceso === true)", "(true)"),
    "servicio: un índice roto tumba la petición": ("src/servicio/acceso.ts",
        "    if (!Array.isArray(v)) return [];\n    return v.filter(esEntrada);\n",
        "    return v as EntradaIndice[];\n"),
    # La entrada OIDC (ADR-0004, enmienda del 2026-11-15): la sesión del SharedWorker
    # (src/editor/oidc.ts, hoy la de las sesiones del servidor; mata pruebas/unidad/oidc.test.ts y, la
    # renovación con C, transporte-c.test.ts), lo que se dice a las pestañas (sesion.ts:
    # sesion.test.ts), la configuración (identidad.ts: sesion.test.ts), las negativas que terminan
    # (transporte-c.ts y proveedor.ts: transporte-c.test.ts) y el authentik de desarrollo
    # (desarrollo/authentik.ts y su blueprint: authentik.test.ts; lo que hace cada decisión del
    # blueprint contra authentik lo prueban pruebas/navegador/entorno/oidc-*.spec.ts, fuera de esta
    # pasada).
    "oidc: el reto PKCE es el verificador (plain)": ("src/editor/oidc.ts",
        "return base64url(await sha256(new TextEncoder().encode(verificador)));",
        "return verificador;"),
    "oidc: code_challenge_method plain": ("src/editor/oidc.ts",
        "code_challenge_method: \"S256\",",
        "code_challenge_method: \"plain\","),
    "oidc: un verificador fuera de RFC 7636 vale": ("src/editor/oidc.ts",
        "if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verificador))",
        "if (false)"),
    "oidc: el state no se compara": ("src/editor/oidc.ts",
        " || vuelta.state !== p.state) {",
        ") {"),
    "oidc: el state se puede usar dos veces": ("src/editor/oidc.ts",
        "    this.pendiente = undefined;\n    if (this.ahora() - p.desde",
        "    if (this.ahora() - p.desde"),
    "oidc: la entrada sin plazo": ("src/editor/oidc.ts",
        "if (this.ahora() - p.desde > PLAZO_ENTRADA_MS) {",
        "if (false) {"),
    "oidc: el nonce no se compara": ("src/editor/oidc.ts",
        "if (r[\"nonce\"] !== esperado.nonce) throw",
        "if (false) throw"),
    "oidc: la entrada sin nonce vale": ("src/editor/oidc.ts",
        "if (esperado.renovada !== true || r[\"nonce\"] !== undefined) {",
        "if (r[\"nonce\"] !== undefined) {"),
    "oidc: otro emisor vale": ("src/editor/oidc.ts",
        "if (r[\"iss\"] !== this.c.emisor) throw",
        "if (false) throw"),
    "oidc: sin el cliente en aud vale": ("src/editor/oidc.ts",
        "if (!aud.includes(this.c.cliente))\n      throw",
        "if (false)\n      throw"),
    "oidc: una audiencia de más vale": ("src/editor/oidc.ts",
        "if (aud.some((a) => a !== this.c.cliente && a !== this.c.audienciaDemonio)) {",
        "if (false) {"),
    "oidc: azp de otro vale": ("src/editor/oidc.ts",
        "if (r[\"azp\"] !== undefined && r[\"azp\"] !== this.c.cliente)\n      throw",
        "if (false)\n      throw"),
    "oidc: un token de identidad caducado vale": ("src/editor/oidc.ts",
        "exp <= ahora - MARGEN_S",
        "exp <= 0"),
    "oidc: un token de identidad del futuro vale": ("src/editor/oidc.ts",
        "iat > ahora + MARGEN_S",
        "iat > Infinity"),
    "oidc: sin segundo factor vale": ("src/editor/oidc.ts",
        "const sinSegundoFactor = !Array.isArray(amr) || !amr.includes(\"mfa\");",
        "const sinSegundoFactor = false;"),
    "oidc: cualquier amr vale": ("src/editor/oidc.ts",
        "const sinSegundoFactor = !Array.isArray(amr) || !amr.includes(\"mfa\");",
        "const sinSegundoFactor = !Array.isArray(amr);"),
    "oidc: otro sub al renovar vale": ("src/editor/oidc.ts",
        "if (esperado.sub !== undefined && sub !== esperado.sub) {",
        "if (false) {"),
    "oidc: el token de la entrada se da dos veces": ("src/editor/oidc.ts",
        "      t.dado = true;\n      return t.acceso;",
        "      return t.acceso;"),
    "oidc: un token que vence pronto se da": ("src/editor/oidc.ts",
        "if ((!t.dado || this.c.reutilizarAcceso === true) && t.vence - ahora > VIDA_MINIMA_S) {",
        "if (!t.dado || this.c.reutilizarAcceso === true) {"),
    "oidc: renovaciones a la vez": ("src/editor/oidc.ts",
        "const siguiente = this.cola.then(\n      () => this.darToken(),\n      () => this.darToken(),\n    );",
        "const siguiente = this.darToken();"),
    "oidc: sin rotación (la renovación vieja)": ("src/editor/oidc.ts",
        "if (r.renovacion !== undefined) t.renovacion = r.renovacion;",
        ""),
    "oidc: invalid_grant no termina la sesión": ("src/editor/oidc.ts",
        "if (e instanceof ErrorDeToken && e.codigo === \"invalid_grant\" && epoca === this.epoca) {",
        "if (false) {"),
    "oidc: salir no revoca": ("src/editor/oidc.ts",
        "    if (t) await this.revocar(t.renovacion);\n",
        ""),
    "oidc: la revocación no-cors con redirect error (no sale)": ("src/editor/oidc.ts",
        "redirect: \"follow\",\n        mode: \"no-cors\",",
        "redirect: \"error\",\n        mode: \"no-cors\","),
    "oidc: un punto del descubrimiento en otro origen vale": ("src/editor/oidc.ts",
        "if (typeof v !== \"string\" || new URL(v).origin !== origen) {",
        "if (typeof v !== \"string\") {"),
    "oidc: el descubrimiento de otro emisor vale": ("src/editor/oidc.ts",
        "if (d[\"issuer\"] !== this.c.emisor) throw",
        "if (false) throw"),
    "oidc: sin S256 en el descubrimiento vale": ("src/editor/oidc.ts",
        "if (!Array.isArray(metodos) || !metodos.includes(\"S256\")) {",
        "if (false) {"),
    "oidc: http fuera del bucle local vale": ("src/editor/oidc.ts",
        "if (u.protocol !== \"https:\" && !(u.protocol === \"http:\" && local)) {",
        "if (u.protocol !== \"https:\" && u.protocol !== \"http:\") {"),
    "oidc: la renovación que acaba tras salir no se revoca": ("src/editor/oidc.ts",
        "if (typeof nueva === \"string\" && nueva !== \"\") void this.revocar(nueva);",
        ""),
    "oidc: tras salir, un fallo de la renovación no es SinSesion": ("src/editor/oidc.ts",
        "      if (epoca !== this.epoca) throw new SinSesion(this.actual.mensaje ?? MENSAJE_FUERA);\n      // invalid_grant",
        "      // invalid_grant"),
    "oidc: lo que no se cree no se revoca": ("src/editor/oidc.ts",
        "if (typeof renovacion === \"string\" && renovacion !== \"\") void this.revocar(renovacion);",
        ""),
    "oidc: sin renovación (offline_access) hay sesión": ("src/editor/oidc.ts",
        "if (r.renovacion === undefined) {\n      throw",
        "if (false) {\n      throw"),
    "oidc: el token de acceso, en sessionStorage": ("src/editor/oidc.ts",
        "      t.dado = true;\n      return t.acceso;",
        "      t.dado = true;\n      sessionStorage.setItem(\"t\", t.acceso);\n      return t.acceso;"),
    "sesion: el cuerpo del error a la pestaña": ("src/editor/sesion.ts",
        "const codigo = typeof e === \"string\" && /^[a-z][a-z0-9_]{0,63}$/.test(e) ? ` ${e}` : \"\";\n    throw new Error(`${metodo}:",
        "const codigo = ` ${JSON.stringify(o)}`;\n    throw new Error(`${metodo}:"),
    "sesion: adiós no quita la pestaña": ("src/editor/sesion.ts",
        "        this.puertos.delete(p);\n",
        ""),
    "sesion: el estado a quien no saludó": ("src/editor/sesion.ts",
        "  conectar(p: PuertoSesion): void {\n",
        "  conectar(p: PuertoSesion): void {\n    this.puertos.add(p);\n"),
    "identidad: una construcción con la fuente de desarrollo": ("src/editor/identidad.ts",
        'if (produccion && c.tipo !== "servidor") {',
        "if (false) {"),
    # La sesión del servidor en el SharedWorker (sesion-servidor.ts, sesion.ts, identidad.ts): mata
    # sesion-servidor.test.ts.
    "sesion: por el servidor, sin la cabecera propia": ("src/editor/sesion.ts",
        '  headers: { "X-Mae-Web": "1", "Content-Type": "application/json" },',
        '  headers: { "Content-Type": "application/json" },'),
    "sesion: por el servidor, sin la cookie": ("src/editor/sesion.ts",
        '  credentials: "same-origin",\n} as const;', '  credentials: "omit",\n} as const;'),
    # Lo del demonio, siempre por el servidor: una ruta de la pasarela de Vite de antes (/mae/…) no.
    "sesion: kb/query por /mae, no por el servidor": ("src/editor/sesion.ts",
        "      consulta: RUTA_CONSULTA_SERVIDOR,", '      consulta: "/mae/kb/query",'),
    "sesion: el reto por /mae, no por el servidor": ("src/editor/sesion.ts",
        "      reto: RUTA_RETO_SERVIDOR,", '      reto: "/mae/identity/challenge",'),
    "sesion: el saludo no mira la sesión otra vez": ("src/editor/sesion.ts",
        "          await this.sesion.refrescar?.();\n", ""),
    "sesion: salir sin el token anti-CSRF": ("src/editor/sesion.ts",
        '          this.enviar(p, { t: "sesion/salida", ...(csrf === undefined ? {} : { csrf }) });',
        '          this.enviar(p, { t: "sesion/salida" });'),
    "sesion-servidor: /_/yo sin la cabecera propia": ("src/editor/sesion-servidor.ts",
        '        headers: { "X-Mae-Web": "1" },', "        headers: {},"),
    "sesion-servidor: /_/yo sin la cookie": ("src/editor/sesion-servidor.ts",
        '        credentials: "same-origin",\n        redirect', '        credentials: "omit",\n        redirect'),
    "sesion-servidor: un 401 no es fuera": ("src/editor/sesion-servidor.ts",
        "    if (r.status === 401) {", "    if (false) {"),
    "sesion-servidor: un error deja el token anti-CSRF de antes": ("src/editor/sesion-servidor.ts",
        "      yo = leerYo(r.texto);\n    } catch {\n      this.poner({ estado: \"error\", mensaje: MENSAJE_SIN_SERVIDOR }, undefined);",
        "      yo = leerYo(r.texto);\n    } catch {\n      this.poner({ estado: \"error\", mensaje: MENSAJE_SIN_SERVIDOR }, this.yo);"),
    "sesion-servidor: el emisor, vacío": ("src/editor/sesion-servidor.ts",
        '    return this.yo?.iss ?? "";', '    return "";'),
    "sesion-servidor: una petición por saludo": ("src/editor/sesion-servidor.ts",
        "    this.enCurso ??= this.mirar()", "    this.enCurso = this.mirar()"),
    "sesion-servidor: leerYo, cualquier emisor": ("src/editor/sesion-servidor.ts",
        "    !URL_DE_CONFIANZA.test(iss) ||\n", ""),
    # La audiencia de /_/yo, la que la página de la clave firma: con su forma, y http solo en local.
    # Matan sesion-servidor.test.ts (leerYo).
    "sesion-servidor: leerYo, cualquier audiencia": ("src/editor/sesion-servidor.ts",
        "    !URL_DE_CONFIANZA.test(aud) ||\n", ""),
    "sesion-servidor: leerYo, http a cualquier sitio": ("src/editor/sesion-servidor.ts",
        r"http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?(?:\/|$)", r"http:\/\/"),
    # El reto lleva la audiencia de la sesión (/_/yo), la única que se firma; sin ella, no se vincula.
    # Matan sesion-servidor.test.ts y sesion-vinculacion.test.ts (el reto) y clave.test.ts.
    "sesion: el reto sin la audiencia de la sesión": ("src/editor/sesion.ts",
        "          ...(aud === undefined ? {} : { aud }),\n", ""),
    "clave: sin audiencia, se firma igual": ("src/editor/clave.ts",
        '      if (audiencia === undefined || audiencia === "") {', "      if (false) {"),
    "clave: una audiencia vacía vale": ("src/editor/clave.ts",
        '      if (audiencia === undefined || audiencia === "") {', "      if (audiencia === undefined) {"),
    "pasarela: /_/yo sin la audiencia": ("src/servicio/bff/pasarela.ts",
        "      aud: o.audiencia,\n", ""),
    # El editor servido por el servidor (estaticos.ts). Matan bff-estaticos.test.ts.
    # Revisión: la sesión, otra vez al subir; y un navegador que no cierra no se queda. Matan bff-ws.test.ts.
    "ws: la sesión no se mira otra vez con el 101": ("src/servicio/bff/ws.ts",
        "      if (o.sesiones.de(id) === null) {\n        otro.destroy();\n        negarla(401);",
        "      if (false) {\n        otro.destroy();\n        negarla(401);"),
    "ws: sin plazo tras la trama de cierre": ("src/servicio/bff/ws.ts",
        "          setTimeout(() => {\n            socket.destroy();\n          }, plazoCierre).unref();\n",
        ""),
    # Una subida rechazada (rechazarSubida: el 404 de otra ruta, el 403 sin Origin, el 503 al parar…),
    # con un cliente que no cierra su lado, se destruye pasado el plazo; también el 404 del servidor sin
    # editor. Matan bff-ws.test.ts y bff-sesion.test.ts.
    "ws: una subida rechazada sin plazo": ("src/servicio/bff/ws.ts",
        "  );\n  setTimeout(() => {\n    socket.destroy();\n  }, plazoMs).unref();\n", "  );\n"),
    "servidor: el 404 de /ws sin plazo": ("src/servicio/bff/servidor.ts",
        "    rechazarSubida(socket, 404, PLAZO_CIERRE_MS);",
        '    socket.end("HTTP/1.1 404 Not Found\\r\\nConnection: close\\r\\nContent-Length: 0\\r\\n\\r\\n");'),
    "pasarela: cualquier tipo que empiece por application/json": ("src/servicio/bff/pasarela.ts",
        r'    if (!/^application\/json\s*(?:;|$)/i.test(req.headers["content-type"] ?? "")) {',
        r'    if (!/^application\/json/i.test(req.headers["content-type"] ?? "")) {'),
    "estaticos: cualquier método": ("src/servicio/bff/estaticos.ts",
        '      if (req.method !== "GET" && req.method !== "HEAD") {', "      if (false) {"),
    "estaticos: sigue un enlace simbólico": ("src/servicio/bff/estaticos.ts",
        "      if (st.isSymbolicLink())\n", "      if (false)\n"),
    "estaticos: sin nosniff": ("src/servicio/bff/estaticos.ts",
        '        "X-Content-Type-Options": "nosniff",\n', ""),
    "estaticos: todo inmutable": ("src/servicio/bff/estaticos.ts",
        "        inmutable: url.startsWith(CON_HUELLA),", "        inmutable: true,"),
    "estaticos: cualquier tipo": ("src/servicio/bff/estaticos.ts",
        "      const tipo = punto > 0 ? TIPOS[nombre.slice(punto)] : undefined;",
        '      const tipo = punto > 0 ? (TIPOS[nombre.slice(punto)] ?? "text/html; charset=utf-8") : undefined;'),
    'estaticos: la ruta, descodificada': ('src/servicio/bff/estaticos.ts',
        ': ficheros.get(ruta);',
        ': ficheros.get(decodeURIComponent(ruta));'),
    "estaticos: otra CSP": ("src/servicio/bff/estaticos.ts",
        '        "Content-Security-Policy": pagina === PAGINA_CARCASA ? CSP_CARCASA : CSP_EDITOR,',
        '        "Content-Security-Policy": "default-src *",'),
    "sesion-servidor: leerYo, cualquier token anti-CSRF": ("src/editor/sesion-servidor.ts",
        "    !/^[A-Za-z0-9_-]{16,256}$/.test(csrf) ||\n", ""),
    # El editor ya no tiene OIDC propio: MAE_WEB_OIDC_* es un error, cualquiera de las tres, sola o con
    # «servidor»; vacías, como si no estuvieran. Y una configuración desconocida (la «oidc» de antes) no
    # vale. Matan sesion.test.ts (la configuración de la identidad).
    "identidad: MAE_WEB_OIDC_* se ignora": ("src/editor/identidad.ts",
        "  if (puestas.length > 0) {", "  if (false) {"),
    "identidad: MAE_WEB_OIDC_* solo con las tres": ("src/editor/identidad.ts",
        "  if (puestas.length > 0) {", "  if (puestas.length === 3) {"),
    "identidad: MAE_WEB_OIDC_AUDIENCIA sola no cuenta": ("src/editor/identidad.ts",
        '"MAE_WEB_OIDC_CLIENTE", "MAE_WEB_OIDC_AUDIENCIA"];', '"MAE_WEB_OIDC_CLIENTE"];'),
    "identidad: MAE_WEB_OIDC_* vacía cuenta": ("src/editor/identidad.ts",
        '(k) => env[k] !== undefined && env[k] !== ""', "(k) => env[k] !== undefined"),
    "identidad: una configuración desconocida vale como la del servidor": ("src/editor/identidad.ts",
        '    throw new Error("falta la configuración de la identidad (__MAE_WEB_IDENTIDAD__)");',
        '    c = { tipo: "servidor" };'),
    # Los tickets del servidor (ADR-0005, enmienda del 2026-11-21): mata transporte-c.test.ts.
    "C: el ticket del servidor, sin la cookie": ("src/editor/transporte-c.ts",
        '    credentials: token === null ? "same-origin" : "omit",', '    credentials: "omit",'),
    "C: el ticket del servidor, sin la cabecera propia": ("src/editor/transporte-c.ts",
        '    headers: token === null ? { "X-Mae-Web": "1" } : {', "    headers: token === null ? {} : {"),
    "C: con el servidor, se renueva con lo que no es un ticket": ("src/editor/transporte-c.ts",
        "renovacion: async () => ({ ticket: await ticket() })", "renovacion: async () => ({ token: await ticket() })"),
    "C: sin sesión en el servidor, sin el mensaje para entrar": ("src/editor/transporte-c.ts",
        "    if (token === null && r.status === 401) throw new SinSesionDelServidor(MENSAJE_SIN_SESION);\n", ""),
    "C: identity_not_bound reconecta": ("src/editor/transporte-c.ts",
        "    if (terminal !== undefined && (r.status === 401 || r.status === 403)) {\n",
        "    if (false) {\n"),
    "C: identity_not_bound sin su mensaje": ("src/editor/transporte-c.ts",
        "\"Tu cuenta no está vinculada a una clave de MAE: vincúlala para poder editar.\"",
        "\"no autorizado\""),
    "C: un renew rechazado sin vincular no cierra": ("src/editor/transporte-c.ts",
        "          if (typeof kind === \"string\" && Object.hasOwn(NEGATIVAS_TERMINALES, kind)) {\n            base.cerrar();\n          }",
        "          void NEGATIVAS_TERMINALES;"),
    "C: en /ws/ticket, un nombre del prototipo es terminal": ("src/editor/transporte-c.ts",
        "      typeof tipo === \"string\" && Object.hasOwn(NEGATIVAS_TERMINALES, tipo)\n",
        "      typeof tipo === \"string\"\n"),
    "C: en el renew, un nombre del prototipo cierra": ("src/editor/transporte-c.ts",
        "          if (typeof kind === \"string\" && Object.hasOwn(NEGATIVAS_TERMINALES, kind)) {\n",
        "          if (typeof kind === \"string\" && kind in NEGATIVAS_TERMINALES) {\n"),
    "C: el kind del renew a la consola sin su forma": ("src/editor/transporte-c.ts",
        "            typeof kind === \"string\" && /^[a-z][a-z0-9_]{0,63}$/.test(kind) ? ` ${kind}` : \"\";\n",
        "            typeof kind === \"string\" ? ` ${kind}` : \"\";\n"),
    "proveedor: una SesionRechazada reconecta": ("src/editor/proveedor.ts",
        "      if (e instanceof SesionRechazada) {\n        this.terminar(e.message);\n        return;\n      }\n",
        ""),
    # kb/join por páginas (ADR-0004, «La respuesta que no cabe»; ADR-022 de MAE, enmienda 1): cada guarda
    # de src/editor/union-paginada.ts y de su uso en el proveedor. Matan pruebas/unidad/union-paginada.test.ts
    # y proveedor-c.test.ts (describe «kb/join por páginas», contra el demonio de mentira). Los ocho de
    # las comprobaciones de la respuesta que antes estaban en el proveedor (y en mutar_demonio.py) se
    # mudaron con ellas.
    "kb/join por páginas: sin pedir páginas": ("src/editor/union-paginada.ts",
        "  return { kb_id: kb, paged: true, ...(despues === undefined ? {} : { after: despues }) };",
        "  return { kb_id: kb, ...(despues === undefined ? {} : { after: despues }) };"),
    "kb/join por páginas: la página siguiente sin after": ("src/editor/union-paginada.ts",
        "  return { kb_id: kb, paged: true, ...(despues === undefined ? {} : { after: despues }) };",
        "  return { kb_id: kb, paged: true };"),
    "kb/join por páginas: no sigue next_after": ("src/editor/union-paginada.ts",
        "    if (pagina.siguiente === undefined) return true;\n", "    return true;\n"),
    "kb/join por páginas: a medias cuenta como unida": ("src/editor/union-paginada.ts",
        "    if (!op.sigue()) return false;\n", ""),
    "kb/join por páginas: un cursor que no avanza vale": ("src/editor/union-paginada.ts",
        "  if (despues !== undefined && compararComoMae(siguiente, despues) <= 0) {",
        "  if (false) {"),
    "kb/join por páginas: el orden de JavaScript": ("src/editor/union-paginada.ts",
        "  if (despues !== undefined && compararComoMae(siguiente, despues) <= 0) {",
        "  if (despues !== undefined && siguiente <= despues) {"),
    "kb/join por páginas: sin tope de páginas": ("src/editor/union-paginada.ts",
        "    if (tope !== undefined && pedidas >= tope) {", "    if (false) {"),
    "kb/join por páginas: el demonio agranda el tope": ("src/editor/union-paginada.ts",
        "    tope ??= paginasMaximas(", "    tope = paginasMaximas("),
    "kb/join por páginas: un tope sin lo que crece la KB": ("src/editor/union-paginada.ts",
        "  return 2 * nodos + 16;", "  return nodos + 16;"),
    "kb/join por páginas: solo se aplica la primera página": ("src/editor/union-paginada.ts",
        "    op.aplicar(pagina.coleccion);", "    if (despues === undefined) op.aplicar(pagina.coleccion);"),
    "kb/join por páginas: un next_after que no es texto es la última página": ("src/editor/union-paginada.ts",
        "  if (siguiente === undefined || siguiente === null) return { coleccion, siguiente: undefined };",
        "  if (typeof siguiente !== \"string\") return { coleccion, siguiente: undefined };"),
    "no ser miembro al unirse pasa": ("src/editor/union-paginada.ts",
        "  if (typeof coleccion !== \"string\") {\n    throw new UnionImposible(",
        "  if (false) {\n    throw new UnionImposible("),
    "C: kb/join con otro principal no termina": ("src/editor/union-paginada.ts",
        "  if (principal !== huella) {", "  if (false) {"),
    # kb/join tiene que decir el principal; antes, ausente, null o vacío valía.
    "C: kb/join sin principal se sigue": ("src/editor/union-paginada.ts",
        "  if (typeof principal !== \"string\" || principal === \"\") {\n"
        "    throw new UnionImposible(\"kb/join no dice con qué principal autorizó\");\n"
        "  }\n"
        "  if (principal !== huella) {",
        "  if (principal !== undefined && principal !== null && principal !== huella) {"),
    "C: session/doc_closed sin volver a leer la colección": ("src/editor/proveedor.ts",
        "          if (!(await this.unirse(c))) return;\n          for (const id of ids) {",
        "          for (const id of ids) {"),
    "C: session/doc_closed sin ser miembro, sin terminar": ("src/editor/proveedor.ts",
        "          if (e instanceof UnionImposible) {\n            this.terminar(e.message);\n            return;\n          }",
        "          if (e instanceof UnionImposible) {\n            return;\n          }"),
    "un rechazo no mira la colección": ("src/editor/proveedor.ts",
        "      if (c === undefined || !(await this.unirse(c))) return;",
        "      if (c === undefined) return;"),
    "pending tras un rechazo no termina": ("src/editor/proveedor.ts",
        "      if (e instanceof UnionImposible) {\n        this.terminar(e.message);\n        return;\n      }",
        "      if (e instanceof UnionImposible) {\n        return;\n      }"),
    "C: el 1011 sin el aviso": ("src/editor/proveedor.ts",
        '  "Esta KB no se puede abrir: una página de MAE no cabe en su tope de salida (un nodo, o la colección con un nodo, pasa de él)";',
        '  "MAE cerró la conexión (1011)";'),
    "authentik: TOTP con el paso siguiente": ("desarrollo/authentik.ts",
        "contador.writeBigUInt64BE(BigInt(paso));",
        "contador.writeBigUInt64BE(BigInt(paso + 1));"),
    "authentik: el guion de ak shell sin mirar los caracteres": ("desarrollo/authentik.ts",
        "if (!/^[A-Za-z0-9_\\-{}\":,]*$/.test(json)) throw",
        "if (false) throw"),
    "authentik: la configuración inicial abierta": ("desarrollo/authentik.ts",
        "    \"a = User.objects.filter(username='akadmin').first()\",\n",
        "    \"a = None\",\n"),
    # la espera al arranque de authentik antes de configurarlo (desarrollo/authentik.ts: authentik.test.ts;
    # que espera de verdad, en un authentik nuevo: scripts/entorno.sh authentik tras authentik-borrar)
    "authentik: configurar no espera al arranque": ("desarrollo/authentik.ts",
        "  const espera = await esperarArranqueDelTrabajador(\n    t,\n    readFileSync(FICHERO_BLUEPRINT, \"utf8\"),\n    plazoMs,\n  );",
        "  const espera = 0;"),
    "authentik: lo que falta al acabar el plazo no para": ("desarrollo/authentik.ts",
        "  if (faltan.length > 0) {",
        "  if (false) {"),
    "authentik: no se espera a akadmin": ("desarrollo/authentik.ts",
        "const buscados = [...buscadosPorBlueprint(blueprint), AKADMIN];",
        "const buscados = buscadosPorBlueprint(blueprint);"),
    "authentik: un !Find que no se lee, no se espera": ("desarrollo/authentik.ts",
        "  if (buscados.length !== todos) {",
        "  if (false) {"),
    "authentik: el guion de arranque mira una vez": ("desarrollo/authentik.ts",
        "    `    if not faltan or time.monotonic() - inicio >= ${String(plazoS)}:`,",
        "    \"    if True:\","),
    "authentik: el guion de arranque sin mirar los caracteres": ("desarrollo/authentik.ts",
        "  if (!/^[A-Za-z0-9_\\-./ [\\]\",]*$/.test(json))\n    throw",
        "  if (false)\n    throw"),
    "blueprint: también credenciales del cliente": ("desarrollo/authentik/mae-web.yaml",
        "      client_id: mae-web-desarrollo\n      grant_types:\n        - authorization_code\n        - refresh_token\n",
        "      client_id: mae-web-desarrollo\n      grant_types:\n        - authorization_code\n        - refresh_token\n        - client_credentials\n"),
    "blueprint: el lector, también credenciales del cliente": ("desarrollo/authentik/mae-web.yaml",
        "      client_id: mae-web-lector-desarrollo\n      grant_types:\n        - authorization_code\n        - refresh_token\n",
        "      client_id: mae-web-lector-desarrollo\n      grant_types:\n        - authorization_code\n        - refresh_token\n        - client_credentials\n"),
    "blueprint: sin TOTP también se entra": ("desarrollo/authentik/mae-web.yaml",
        "not_configured_action: deny",
        "not_configured_action: skip"),
    "blueprint: contraseñas de aplicación": ("desarrollo/authentik/mae-web.yaml",
        "        - authentik.core.auth.InbuiltBackend\n",
        "        - authentik.core.auth.InbuiltBackend\n        - authentik.core.auth.TokenBackend\n"),
    "blueprint: basta una política (grupo O PKCE)": ("desarrollo/authentik/mae-web.yaml",
        "      # Todas las condiciones: el grupo Y el PKCE.\n      policy_engine_mode: all",
        "      # Todas las condiciones: el grupo Y el PKCE.\n      policy_engine_mode: any"),
    "blueprint: el lector, con basta una política (grupo O PKCE)": ("desarrollo/authentik/mae-web.yaml",
        "      provider: !KeyOf proveedor-lector\n      policy_engine_mode: all",
        "      provider: !KeyOf proveedor-lector\n      policy_engine_mode: any"),
    "blueprint: la vuelta por expresión regular": ("desarrollo/authentik/mae-web.yaml",
        "        - matching_mode: strict\n          url: !Format\n            - \"http://127.0.0.1:%s/src/editor/vuelta.html\"",
        "        - matching_mode: regex\n          url: !Format\n            - \"http://127.0.0.1:%s/src/editor/vuelta.html\""),
    # la audiencia del demonio, solo en un token que pide el alcance mae-daemon (authentik.test.ts).
    # Que un token de la misma cuenta sin ella no vale en el demonio de verdad (MAE 0.14.168) lo prueba
    # pruebas/navegador/entorno/oidc-vinculada.spec.ts, fuera de esta pasada.
    "blueprint: la audiencia del demonio en cualquier token": ("desarrollo/authentik/mae-web.yaml",
        "      name: \"mae-web: audiencia de mae-daemon\"\n    attrs:\n      scope_name: mae-daemon\n",
        "      name: \"mae-web: audiencia de mae-daemon\"\n    attrs:\n      scope_name: openid\n"),
    "blueprint: el lector, la audiencia de su demonio en cualquier token": ("desarrollo/authentik/mae-web.yaml",
        "      name: \"mae-web: audiencia del demonio del lector\"\n    attrs:\n      scope_name: mae-daemon\n",
        "      name: \"mae-web: audiencia del demonio del lector\"\n    attrs:\n      scope_name: openid\n"),
    "blueprint: PKCE sin exigir S256": ("desarrollo/authentik/mae-web.yaml",
        "request.context.get(\"oauth_code_challenge_method\") == \"S256\"",
        "request.context.get(\"oauth_code_challenge_method\") in (\"S256\", \"plain\")"),
    # la configuración del despliegue de ejemplo en el demonio del entorno (desarrollo/authentik.ts,
    # configuracionDemonio: authentik.test.ts). Lo que hace cada clave contra el demonio de verdad lo
    # prueba pruebas/navegador/entorno/oidc-vinculada.spec.ts, fuera de esta pasada.
    "authentik: un usuario nuevo pisa los secretos de los que había": ("desarrollo/authentik.ts",
        "    if (Object.hasOwn(todos, u)) continue;\n",
        ""),
    "demonio OIDC: sin puerta de grupo": ("desarrollo/authentik.ts",
        "    `allowed_groups = [\"${GRUPO_DEMONIO}\"]`,",
        "    \"allowed_groups = []\","),
    "demonio OIDC: el grupo del demonio, el de la aplicación": ("desarrollo/authentik.ts",
        "export const GRUPO_DEMONIO = \"grupo-prueba-demonio\";",
        "export const GRUPO_DEMONIO = \"grupo-prueba-editores\";"),
    "demonio OIDC: sin la vinculación por prueba de posesión": ("desarrollo/authentik.ts",
        "    \"identity_binding_enabled = true\",",
        "    \"identity_binding_enabled = false\","),
    "demonio OIDC: /ws sin tokens del proveedor vinculados": ("desarrollo/authentik.ts",
        "    \"ws_accept_bound_idp = true\",",
        "    \"ws_accept_bound_idp = false\","),
    "demonio OIDC: sin la CA del JWKS": ("desarrollo/authentik.ts",
        "    'jwks_ca_file = \"/tls/ws.crt\"',\n",
        ""),
    "demonio OIDC: el tope de las pruebas, el de desarrollo": ("desarrollo/authentik.ts",
        "{ arrancar: 900, pruebas: 75 }",
        "{ arrancar: 900, pruebas: 900 }"),
    "demonio OIDC: el tope de las pruebas, el del aviso": ("desarrollo/authentik.ts",
        "{ arrancar: 900, pruebas: 75 }",
        "{ arrancar: 900, pruebas: 60 }"),
    "demonio OIDC: el tope de desarrollo, sin tope": ("desarrollo/authentik.ts",
        "{ arrancar: 900, pruebas: 75 }",
        "{ arrancar: 0, pruebas: 75 }"),
    "blueprint: usuario3 también en el grupo del demonio": ("desarrollo/authentik/mae-web.yaml",
        "      name: Usuario 3 (pruebas)\n      path: mae-web-pruebas\n      is_active: true\n      groups:\n        - !KeyOf grupo\n",
        "      name: Usuario 3 (pruebas)\n      path: mae-web-pruebas\n      is_active: true\n      groups:\n        - !KeyOf grupo\n        - !KeyOf grupo-demonio\n"),
    "sesion: data.kind del error JSON-RPC sin filtrar": ("src/editor/sesion.ts",
        "const tipo = typeof k === \"string\" && /^[a-z][a-z0-9_]{0,63}$/.test(k) ? ` ${k}` : \"\";",
        "const tipo = typeof k === \"string\" ? ` ${k}` : \"\";"),
    "sesion: data.kind del error JSON-RPC sin tope de largo": ("src/editor/sesion.ts",
        "const tipo = typeof k === \"string\" && /^[a-z][a-z0-9_]{0,63}$/.test(k) ? ` ${k}` : \"\";",
        "const tipo = typeof k === \"string\" && /^[a-z_]{1,}$/.test(k) ? ` ${k}` : \"\";"),
    "sesion: la negativa del escucha sin el kind de MAE": ("src/editor/sesion.ts",
        "const e = typeof o[\"kind\"] === \"string\" ? o[\"kind\"] : o[\"error\"];",
        "const e = o[\"error\"];"),
    "C: group_required reconecta": ("src/editor/transporte-c.ts",
        "  group_required: \"Tu cuenta no está en el grupo que da acceso a MAE.\",\n",
        ""),
    # la barra de la sesión: «Entrar» no se mueve con la primera respuesta del SharedWorker ni con los
    # textos de estado (src/editor/sesion.ts y estilos.css: pruebas/navegador/sesion.spec.ts)
    "sesion: el estado de la sesión y su aviso, delante y detrás de «Entrar»": ("src/editor/sesion.ts",
        "barra.append(...(op.conKbs ? [selector, \" \"] : []), estado, \" \", aviso, \" \", entrar, \" \", salir);",
        "barra.append(...(op.conKbs ? [selector, \" \"] : []), estado, \" \", entrar, \" \", salir, \" \", aviso);"),
    "sesion: «Salir» ocupa sitio hasta la primera respuesta": ("src/editor/sesion.ts",
        "  salir.hidden = true;\n",
        ""),
    "estilos: la barra de la sesión, detrás de los textos de la cabecera": ("src/editor/estilos.css",
        "#sesion {\n  margin-left: auto;\n",
        "#sesion {\n"),
    'estilos: un aviso largo parte la barra de la sesión': ('src/editor/estilos.css',
        '#sesion {\n  margin-left: auto;\n  display: flex;\n',
        '#sesion {\n  margin-left: auto;\n'),
    # La página de la clave (ADR-0017): la clave en la memoria de la página (src/editor/clave.ts:
    # pruebas/unidad/clave.test.ts y construccion-clave.test.ts), su vista (clave-vista.ts:
    # pruebas/navegador/clave.spec.ts), la vinculación en el SharedWorker (sesion.ts:
    # sesion-vinculacion.test.ts) y la carga de mae-crypto. De punta a punta, con authentik, el servidor
    # y el demonio: pruebas/navegador/entorno/oidc-editor.spec.ts, fuera de esta pasada.
    'clave: la audiencia del reto, no la de la sesión': ('src/editor/clave.ts',
        '        audience: audiencia,',
        '        audience: (JSON.parse(r.reto) as { aud: string }).aud,'),
    'clave: el emisor del reto, no el de la sesión': ('src/editor/clave.ts',
        '        issuer: r.iss,',
        '        issuer: (JSON.parse(r.reto) as { iss: string }).iss,'),
    'clave: el sujeto del reto, no el de la sesión': ('src/editor/clave.ts',
        '        subject: r.sub,',
        '        subject: (JSON.parse(r.reto) as { sub: string }).sub,'),
    'clave: la prueba de otro reto se presenta': ('src/editor/clave.ts',
        'if (firmado.body.challenge_id !== r.id || firmado.body.public_key !== t.info.public_key) {',
        'if (firmado.body.public_key !== t.info.public_key) {'),
    'clave: otra huella vinculada vale': ('src/editor/clave.ts',
        'if (hecha.principal !== t.info.fingerprint) {',
        'if (false) {'),
    'clave: el suelo de la frase, 11': ('src/editor/clave.ts',
        'export const MINIMO_FRASE = 12;',
        'export const MINIMO_FRASE = 11;'),
    'clave: la frase contada en unidades UTF-16': ('src/editor/clave.ts',
        '  return Array.from(frase.normalize("NFC")).length;',
        '  return frase.length;'),
    'clave: la frase contada sin NFC': ('src/editor/clave.ts',
        '  return Array.from(frase.normalize("NFC")).length;',
        '  return Array.from(frase).length;'),
    'clave: la frase sin confirmar': ('src/editor/clave.ts',
        '  if (frase !== confirmacion) return "Las dos frases no coinciden.";\n',
        ''),
    'clave: olvidar sin retirar la instancia': ('src/editor/clave.ts',
        '        t.cripto.dispose();',
        '        void 0;'),
    'clave: olvidar sin forget': ('src/editor/clave.ts',
        '        t.cripto.forget(t.info.key);',
        '        void t.info.key;'),
    'clave: olvidar se queda con la clave': ('src/editor/clave.ts',
        '    this.tenida = undefined;\n    if (t !== undefined) {',
        '    if (t !== undefined) {'),
    'clave: olvidar sin la copia confirmada': ('src/editor/clave.ts',
        '      if (op.sinCopia !== true) {',
        '      if (false) {'),
    'clave: descartar una clave vinculada': ('src/editor/clave.ts',
        '      if (t.vista.vinculada !== undefined) {',
        '      if (false) {'),
    'clave: confirmar la copia sin descargarla': ('src/editor/clave.ts',
        '    if (!t.vista.copiaHecha) throw new FalloDeClave("Descarga antes la copia.");\n',
        ''),
    'clave: generar sobre otra clave': ('src/editor/clave.ts',
        '      this.libre();\n      if (!etiquetaValida(etiqueta)) {',
        '      if (!etiquetaValida(etiqueta)) {'),
    'clave: abrir sobre otra clave': ('src/editor/clave.ts',
        '      this.libre();\n      return this.conInstancia((cripto) => {\n        const cabecera',
        '      return this.conInstancia((cripto) => {\n        const cabecera'),
    # Una copia que no abre, o una forma pública que falla tras generate (clave.test.ts).
    'clave: una instancia que no se queda la clave no se retira': ('src/editor/clave.ts',
        '      if (this.tenida?.cripto !== cripto) cripto.dispose();',
        '      void cripto;'),
    'clave: una instancia creada tras olvidar se queda la clave': ('src/editor/clave.ts',
        '      if (this.epoca !== epoca) throw',
        '      if (false) throw'),
    'clave: el error de mae-crypto con su texto': ('src/editor/clave.ts',
        '    return MENSAJES_CRIPTO[e.code] ?? `mae-crypto no pudo hacerlo (${e.code}).`;',
        '    return e.message;'),
    'clave: cualquier error con su texto': ('src/editor/clave.ts',
        '  return `No se pudo hacer (${e instanceof Error ? e.name : typeof e}).`;',
        '  return `No se pudo hacer (${String(e)}).`;'),
    'clave: la huella en sessionStorage': ('src/editor/clave.ts',
        '        const info = cripto.generate();',
        '        const info = cripto.generate();\n        globalThis.sessionStorage.setItem("huella", info.fingerprint);'),
    'clave: la semilla exportada': ('src/editor/clave.ts',
        '        const info = cripto.generate();',
        '        const info = cripto.generate();\n        void (cripto as unknown as MaeCrypto).exportSeed(info.key);'),
    # Con el nombre del almacén partido: lo tiene que ver el espía de los almacenes de clave.test.ts.
    'clave: la huella en localStorage, con el nombre partido': ('src/editor/clave.ts',
        '        const info = cripto.generate();',
        '        const info = cripto.generate();\n        (Reflect.get(globalThis, ["local", "Storage"].join("")) as Storage | undefined)?.setItem("huella", info.fingerprint);'),
    'clave: la clave en IndexedDB, con el nombre partido': ('src/editor/clave.ts',
        '        const info = cripto.generate();',
        '        const info = cripto.generate();\n        void (Reflect.get(globalThis, ["indexed", "DB"].join("")) as IDBFactory | undefined)?.open("clave");'),
    'mae-crypto: la huella sin comprobar': ('src/mae-crypto/cargar.ts',
        '  if (huella !== WASM_SHA256) {',
        '  if (false) {'),
    'mae-crypto: la entropía de prueba en producción': ('src/mae-crypto/cargar.ts',
        '  return instantiate(copia);',
        '  return instantiate(copia, {\n    randomFill: (v) => crypto.getRandomValues(v),\n    dangerouslyReplaceEntropyForTests: true,\n  });'),
    'mae-crypto: otra huella fijada en la página': ('src/mae-crypto/huella.ts',
        'export const WASM_SHA256 = "',
        'export const WASM_SHA256 = "0'),
    'vinculación: el emisor del reto, no el de la sesión': ('src/editor/sesion.ts',
        '          iss,\n          sub: quien.sub,',
        '          iss: String((JSON.parse(r.reto) as { iss: unknown }).iss),\n          sub: quien.sub,'),
    'vinculación: el sujeto del reto, no el de la sesión': ('src/editor/sesion.ts',
        '          sub: quien.sub,',
        '          sub: String((JSON.parse(r.reto) as { sub: unknown }).sub),'),
    'vinculación: la sonda vale como reto': ('src/editor/sesion.ts',
        '    throw new ErrorDelDemonio("/identity/challenge", 200, "binding_unavailable");',
        '    return { id: String(id), reto: String(reto) };'),
    'vinculación: la respuesta de bind sin mirar': ('src/editor/sesion.ts',
        '    throw new ErrorDelDemonio("/identity/bind", 200, "unexpected_answer");',
        '    return { principal: String(principal), kind: String(kind), bound_by: String(bound_by) };'),
    'vinculación: el tipo de la negativa sin filtrar': ('src/editor/sesion.ts',
        '    const tipo = typeof k === "string" && IDENTIFICADOR.test(k) ? k : undefined;',
        '    const tipo = typeof k === "string" ? k : undefined;'),
    'vinculación: el campo de la negativa sin filtrar': ('src/editor/sesion.ts',
        '    const campo = typeof f === "string" && IDENTIFICADOR.test(f) ? f : undefined;',
        '    const campo = typeof f === "string" ? f : undefined;'),
    'vinculación: la prueba con campos de más': ('src/editor/sesion.ts',
        '        { challenge_id: c.challenge_id, public_key: c.public_key, signature: c.signature },',
        '        { ...c },'),
    'vinculación: el reto sin sesión': ('src/editor/sesion.ts',
        '        if (this.sesion.estado.estado !== "dentro" || quien === undefined) {\n          throw new Error("no hay sesión");\n        }\n',
        ''),
    'vinculación: cualquier huella': ('src/editor/sesion.ts',
        '        if (typeof m.huella !== "string" || !/^SHA256:[A-Za-z0-9+/]{43}$/.test(m.huella)) {',
        '        if (false) {'),
    'vinculación: la prueba sin mirar su base64': ('src/editor/sesion.ts',
        '        !b64.test(c.public_key) ||\n        !b64.test(c.signature)',
        '        false'),
    'vinculación: la pestaña empareja por orden': ('src/editor/sesion.ts',
        '        const w = this.esperando.get(m.n);\n        this.esperando.delete(m.n);\n        if (m.t === "sesion/reto") {',
        '        const [n0, w] = [...this.esperando.entries()][0] ?? [];\n        this.esperando.delete(n0 ?? -1);\n        if (m.t === "sesion/reto") {'),
    'vista: olvidar antes de confirmar la copia': ('src/editor/clave-vista.ts',
        '    olvidar.disabled = v === undefined || !v.guardada;',
        '    olvidar.disabled = v === undefined;'),
    'vista: las frases de la copia se quedan en sus campos': ('src/editor/clave-vista.ts',
        '      frase.value = "";\n      fraseOtra.value = "";\n',
        ''),
    'vista: la frase de abrir se queda en su campo': ('src/editor/clave-vista.ts',
        '      fraseAbrir.value = "";\n',
        ''),
    'vista: el error con su texto': ('src/editor/clave-vista.ts',
        '    error.textContent = mensajeDeError(e);',
        '    error.textContent = String(e);'),
    'vista: vincular sin sesión': ('src/editor/clave-vista.ts',
        '      !dentro ||\n',
        ''),
    # La copia antes de vincular (ADR-0017, enmienda del 2026-11-28): pruebas/navegador/clave.spec.ts.
    'vista: vincular sin copia': ('src/editor/clave-vista.ts',
        '      !conCopia ||\n',
        ''),
    'vista: descartar una clave vinculada': ('src/editor/clave-vista.ts',
        '      v === undefined || v.origen !== "generada" || v.guardada || v.vinculada !== undefined;',
        '      v === undefined || v.origen !== "generada" || v.guardada;'),
    'vista: el foco no pasa al paso siguiente': ('src/editor/clave-vista.ts',
        '    if (destino !== undefined && vigente()) irAlPaso(raiz, destino);\n',
        ''),
    'vista: un fichero de cualquier tamaño': ('src/editor/clave-vista.ts',
        '      if (archivo.size > 64 * 1024) {',
        '      if (false) {'),
    # Lo mismo en la vista, que las unitarias no cargan: lo tiene que ver el espía de clave.spec.ts.
    # El nombre, en base64: el minificador junta un nombre partido (["local", "Storage"].join("")),
    # y entonces lo ve antes la comprobación de lo construido; atob no lo evalúa.
    'vista: la huella en localStorage, con el nombre en base64': ('src/editor/clave-vista.ts',
        '      const v = await clave.generar(etiqueta.value.trim());',
        '      const v = await clave.generar(etiqueta.value.trim());\n      (Reflect.get(globalThis, atob("bG9jYWxTdG9yYWdl")) as Storage).setItem("huella", v.huella);'),
    'vista: la clave en IndexedDB, con el nombre en base64': ('src/editor/clave-vista.ts',
        '      const v = await clave.generar(etiqueta.value.trim());',
        '      const v = await clave.generar(etiqueta.value.trim());\n      void (Reflect.get(globalThis, atob("aW5kZXhlZERC")) as IDBFactory).open("clave");'),
    # Las salidas (ADR-0017, «Las salidas»; clave.ts, vigilarSalidas: clave.test.ts; lo que se dice y
    # lo que se desactiva, clave-vista.ts: clave.spec.ts).
    'salidas: pagehide hacia la caché de ida y vuelta no olvida': ('src/editor/clave.ts',
        '  op.ventana.addEventListener("pagehide", salir);',
        '  op.ventana.addEventListener("pagehide", (e) => {\n    if (!(e as PageTransitionEvent).persisted) salir();\n  });'),
    'salidas: freeze no olvida': ('src/editor/clave.ts',
        '  op.documento.addEventListener("freeze", salir);\n',
        ''),
    'salidas: sin plazo de inactividad': ('src/editor/clave.ts',
        '    if (clave.vista !== undefined) {\n      op.olvidada({ motivo: "inactividad"',
        '    if (false) {\n      op.olvidada({ motivo: "inactividad"'),
    'salidas: la actividad no aplaza': ('src/editor/clave.ts',
        '        if (e.isTrusted) marcar();',
        '        void e;'),
    # La actividad, solo la de quien usa la página; el plazo, con el mayor de los dos relojes
    # (clave.test.ts; la de un script, también clave.spec.ts).
    'salidas: la actividad de un script aplaza': ('src/editor/clave.ts',
        '        if (e.isTrusted) marcar();',
        '        marcar();'),
    'salidas: solo el reloj de la hora': ('src/editor/clave.ts',
        '  const pasado = () => Math.max(monotono() - ultima.monotono, pared() - ultima.pared);',
        '  const pasado = () => pared() - ultima.pared;'),
    'salidas: solo el reloj monótono': ('src/editor/clave.ts',
        '  const pasado = () => Math.max(monotono() - ultima.monotono, pared() - ultima.pared);',
        '  const pasado = () => monotono() - ultima.monotono;'),
    'salidas: al volver no se comprueba': ('src/editor/clave.ts',
        '  op.documento.addEventListener("visibilitychange", comprobar);',
        '  op.documento.addEventListener("visibilitychange", () => undefined);'),
    'salidas: quince minutos de inactividad': ('src/editor/clave.ts',
        'export const INACTIVIDAD_MS = 10 * 60_000;',
        'export const INACTIVIDAD_MS = 15 * 60_000;'),
    'vista: el olvido de una salida no se dice': ('src/editor/clave-vista.ts',
        '        estado.textContent = avisoDeOlvido(o);',
        '        void o;'),
    'vista: el olvido de una salida no repinta': ('src/editor/clave-vista.ts',
        '      soltar();\n      if (o.vista !== undefined) {',
        '      if (o.vista !== undefined) {'),
    # Olvidar no espera a lo que está en curso, y lo cancela; nada se cuelga (clave.ts:
    # clave.test.ts; sesion.ts: sesion-vinculacion.test.ts; clave-vista.ts: clave.spec.ts).
    'clave: olvidar espera a lo que está en curso': ('src/editor/clave.ts',
        '    }\n    return this.olvidarYa();\n  }',
        '    }\n    if (this.enCurso !== undefined) throw new FalloDeClave("Espera a que acabe lo que está en curso.");\n    return this.olvidarYa();\n  }'),
    'clave: olvidar no cancela lo que está en curso': ('src/editor/clave.ts',
        '    enCurso?.abort(new FalloDeClave("Se olvidó la clave."));',
        '    void enCurso;'),
    # Olvidar no falla aunque fallen forget y dispose, y el fallo no sale con su texto (clave.ts:
    # clave.test.ts; lo que enseña la página, clave.spec.ts).
    'clave: un fallo de forget se escapa': ('src/editor/clave.ts',
        '      } catch (e) {\n        avisarDeFallo("forget", e);\n      }',
        '      } finally {\n        void 0;\n      }'),
    'clave: un fallo de dispose se escapa': ('src/editor/clave.ts',
        '      } catch (e) {\n        avisarDeFallo("dispose", e);\n      }',
        '      } finally {\n        void 0;\n      }'),
    'clave: el fallo al olvidar, con su texto': ('src/editor/clave.ts',
        '  console.error(`La clave: ${que} falló al olvidarla (${cual}).`);',
        '  console.error(`La clave: ${que} falló al olvidarla (${cual}: ${String(e)}).`);'),
    # Una vinculación presentada y sin respuesta pudo hacerse, y se dice (clave.ts: clave.test.ts;
    # clave-vista.ts: clave.test.ts y clave.spec.ts).
    'clave: la vinculación presentada no queda incierta': ('src/editor/clave.ts',
        '      t.vista.vinculacionIncierta = true;\n      let hecha',
        '      let hecha'),
    'clave: el plazo de la vinculación sin el aviso': ('src/editor/clave.ts',
        '        if (e instanceof SinRespuesta) {\n          throw new FalloDeClave(',
        '        if (false) {\n          throw new FalloDeClave('),
    'clave: una negativa borra la incertidumbre de antes': ('src/editor/clave.ts',
        '        if (negativaCierta(e)) t.vista.vinculacionIncierta = incierta;',
        '        if (negativaCierta(e)) t.vista.vinculacionIncierta = false;'),
    'clave: una negativa deja la vinculación incierta': ('src/editor/clave.ts',
        '        if (negativaCierta(e)) t.vista.vinculacionIncierta = incierta;\n',
        ''),
    'vista: descartar en vuelo sin el aviso': ('src/editor/clave-vista.ts',
        '  return v?.vinculacionIncierta === true',
        '  return false'),
    'vista: olvidar sin la vista de lo olvidado': ('src/editor/clave-vista.ts',
        '    decir(avisoAlOlvidar(olvidada, sinCopia));',
        '    decir(avisoAlOlvidar(undefined, sinCopia));'),
    'clave: lo colgado deja la página ocupada': ('src/editor/clave.ts',
        '    this.enCurso = undefined;\n    const t = this.tenida;',
        '    const t = this.tenida;'),
    'clave: el reto sin la señal': ('src/editor/clave.ts',
        '      const r0 = await v.reto(t.info.fingerprint, senal);',
        '      const r0 = await v.reto(t.info.fingerprint);'),
    'clave: una vinculación que acaba tras olvidar vale': ('src/editor/clave.ts',
        '      if (this.tenida !== t) throw new FalloDeClave("La clave se olvidó mientras se vinculaba.");\n',
        ''),
    'sesión: la pestaña espera al SharedWorker sin plazo': ('src/editor/sesion.ts',
        '      }, this.plazoMs);',
        '      }, this.plazoMs * 1000);'),
    'sesión: cancelar no rechaza': ('src/editor/sesion.ts',
        '      senal?.addEventListener("abort", alCancelar, { once: true });',
        '      void alCancelar;'),
    'sesión: un SharedWorker caído no rechaza nada': ('src/editor/sesion.ts',
        '      w.mal(new SinRespuesta("el SharedWorker no contesta"));',
        '      void w;'),
    'vinculación: el demonio sin plazo': ('src/editor/sesion.ts',
        '    }, op.plazoMs ?? PLAZO_IDENTIDAD_MS);',
        '    }, (op.plazoMs ?? PLAZO_IDENTIDAD_MS) * 1000);'),
    'vinculación: la señal de quien pide no cancela': ('src/editor/sesion.ts',
        '    op.senal?.addEventListener("abort", cancelar, { once: true });',
        '    void cancelar;'),
    'vinculación: el plazo del demonio no llega como tal': ('src/editor/sesion.ts',
        '        ...(e instanceof SinRespuesta ? { sinRespuesta: true as const } : {}),\n',
        ''),
    'vinculación: el plazo del demonio, mayor que el de la pestaña': ('src/editor/sesion.ts',
        'export const PLAZO_IDENTIDAD_MS = 15_000;',
        'export const PLAZO_IDENTIDAD_MS = 45_000;'),
    'vista: olvidar desactivado con algo en curso': ('src/editor/clave-vista.ts',
        '    olvidar.disabled = v === undefined || !v.guardada;',
        '    olvidar.disabled = ocupada || v === undefined || !v.guardada;'),
    'vista: descartar desactivado con algo en curso': ('src/editor/clave-vista.ts',
        '      v === undefined || v.origen !== "generada" || v.guardada || v.vinculada !== undefined;\n',
        '      v === undefined || v.origen !== "generada" || v.guardada || v.vinculada !== undefined;\n    descartar.disabled = ocupada;\n'),
    'vista: olvidar por la cola de las acciones': ('src/editor/clave-vista.ts',
        '  olvidar.addEventListener("click", () => {\n    olvidarAhora(false);\n  });',
        '  olvidar.addEventListener("click", () => {\n    void accion(() => {\n      olvidarAhora(false);\n      return Promise.resolve(undefined);\n    });\n  });'),
    'vista: lo cancelado sigue diciendo su error': ('src/editor/clave-vista.ts',
        '      if (vigente()) fallar(e);',
        '      fallar(e);'),
    # El enlace de la copia (clave-vista.ts: clave.spec.ts).
    'vista: el enlace de la copia, revocado en seguida': ('src/editor/clave-vista.ts',
        '  }, VIDA_ENLACE_COPIA_MS);',
        '  }, 0);'),
    'vista: el enlace de la copia, sin revocar al salir': ('src/editor/clave-vista.ts',
        '      for (const u of [...enlaces]) revocar(u);',
        '      void enlaces;'),
    # La entropía de prueba con un nombre calculado (el recuento de construccion-clave.test.ts no lo ve;
    # lo ve lo que hace: clave.test.ts, «la carga de mae-crypto»), el módulo de la entropía de prueba en
    # el grafo, y otro módulo que importa instantiate (construccion-clave.test.ts).
    'mae-crypto: la entropía de prueba con el nombre calculado': ('src/mae-crypto/cargar.ts',
        '  return instantiate(copia);',
        '  return instantiate(copia, {\n    [atob("cmFuZG9tRmlsbA==")]: (v: Uint8Array) => v.fill(7),\n    [atob("ZGFuZ2Vyb3VzbHlSZXBsYWNlRW50cm9weUZvclRlc3Rz")]: true,\n  } as never);'),
    'mae-crypto: el cargador importa la entropía de prueba': ('src/mae-crypto/cargar.ts',
        'import { WASM_SHA256 } from "./huella.ts";',
        'import { WASM_SHA256 } from "./huella.ts";\nimport { entropiaFija } from "../../pruebas/comun/entropia-de-prueba.ts";\nvoid entropiaFija;'),
    'clave: instantiate también en clave.ts': ('src/editor/clave.ts',
        'import { MaeCryptoError, type KeyInfo, type MaeCrypto } from "mae-crypto";',
        'import { instantiate, MaeCryptoError, type KeyInfo, type MaeCrypto } from "mae-crypto";\nObject.assign(globalThis, { instantiate });'),
    # Los almacenes en el camino del SharedWorker (sesion.ts: el espía de sesion-vinculacion.test.ts).
    # Solo leerlo, sin que nada falle si no está (Node lanza al escribir sin --localstorage-file, y eso
    # lo ve cualquier prueba): esto solo lo ve el espía de los almacenes.
    'vinculación: lee localStorage, en el SharedWorker, sin fallar': ('src/editor/sesion.ts',
        '        // El emisor, el sujeto y la audiencia de ESTA sesión',
        '        try {\n          void Reflect.get(globalThis, atob("bG9jYWxTdG9yYWdl"));\n        } catch {\n          // nada\n        }\n        // El emisor, el sujeto y la audiencia de ESTA sesión'),
    'vinculación: la huella en localStorage, en el SharedWorker': ('src/editor/sesion.ts',
        '        // El emisor, el sujeto y la audiencia de ESTA sesión',
        '        (Reflect.get(globalThis, atob("bG9jYWxTdG9yYWdl")) as Storage).setItem("huella", m.huella);\n        // El emisor, el sujeto y la audiencia de ESTA sesión'),
    # la cabecera de org-literal-v1 rehecha desde los campos (src/lector/org-literal.ts), contra los
    # vectores compartidos con MAE (pruebas/datos/org-literal-v1.json)
    "org-literal: sin espacio entre la clave y el valor": ("src/lector/org-literal.ts",
        "`${prefijo} ${valor}`", "`${prefijo}${valor}`"),
    "org-literal: un valor vacío lleva espacio": ("src/lector/org-literal.ts",
        'valor === "" ? prefijo :', 'false ? prefijo :'),
    "org-literal: el orden del objeto, no property_order": ("src/lector/org-literal.ts",
        "for (const clave of c.property_order) {", "for (const clave of Object.keys(c.properties)) {"),
    "org-literal: una clave fuera del orden pasa": ("src/lector/org-literal.ts",
        "    if (!vistas.has(clave))\n", "    if (false)\n"),
    "org-literal: una clave repetida pasa": ("src/lector/org-literal.ts",
        "if (vistas.has(clave)) throw", "if (false) throw"),
    "org-literal: una clave no válida pasa": ("src/lector/org-literal.ts",
        "if (!CLAVE.test(clave)) throw", "if (false) throw"),
    "org-literal: un valor que no es una línea pasa": ("src/lector/org-literal.ts",
        'typeof valor !== "string" || SALTO.test(valor)', 'typeof valor !== "string"'),
    "org-literal: el retorno de carro no es un salto": ("src/lector/org-literal.ts",
        "const SALTO = /[\\r\\n]/;", "const SALTO = /\\n/;"),
    "org-literal: el título siempre": ("src/lector/org-literal.ts",
        "if (c.has_title_line) {", "if (true) {"),
    "org-literal: un título con salto pasa": ("src/lector/org-literal.ts",
        "if (SALTO.test(c.title)) throw", "if (false) throw"),
    "org-literal: las etiquetas siempre": ("src/lector/org-literal.ts",
        "if (c.has_filetags_line) {", "if (true) {"),
    "org-literal: sin etiquetas sale ::": ("src/lector/org-literal.ts",
        'c.tags.length === 0 ? "" :', 'false ? "" :'),
    "org-literal: una etiqueta no válida pasa": ("src/lector/org-literal.ts",
        "if (!ETIQUETA.test(t)) throw", "if (false) throw"),
    "org-literal: las etiquetas antes del título": ("src/lector/org-literal.ts",
        "lineas.push(linea(\"#+title:\", c.title));", "lineas.splice(lineas.length - 1, 0, linea(\"#+title:\", c.title));"),
    # Formato a la vista: enlaces y listas (src/mae-org/formato.ts y src/editor/formato-cm.ts)
    'formato: los enlaces no dan elementos': ('src/mae-org/formato.ts',
        'elementos.push(enlace(t, i));', 'void enlace(t, i);'),
    'formato: un enlace con descripción deja ver el destino': ('src/mae-org/formato.ts',
        '? [tramo(abre.inicio, medio.fin), tramo(cierra.inicio, cierra.fin)]', '? [tramo(abre.inicio, abre.fin), tramo(cierra.inicio, cierra.fin)]'),
    'formato: el «]]» de un enlace sin descripción hace de «][»': ('src/mae-org/formato.ts',
        'medio && medio !== cierra && medio.fin <= cierra.inicio', 'medio && medio.fin <= cierra.fin'),
    'formato: las viñetas con número también': ('src/mae-org/formato.ts',
        'if (t.fin - t.inicio === 1) {', 'if (true) {'),
    'formato: sin casillas': ('src/mae-org/formato.ts',
        '        tipo: "casilla",\n', '        tipo: "termino",\n'),
    'formato: sin términos': ('src/mae-org/formato.ts',
        'elementos.push({ tipo: "termino", ...tramo(t.inicio, t.fin), ocultos: [] });', ''),
    'formato: la casilla escribe siempre la X': ('src/editor/formato-cm.ts',
        'insert: casilla === "[X]" ? " " : "X"', 'insert: "X"'),
    'formato: cualquier cosa es una casilla al marcarla': ('src/editor/formato-cm.ts',
        '  if (!CASILLAS.has(casilla as "[ ]")) return null;\n', ''),
    'formato: el clic en la casilla le quita el foco al editor': ('src/editor/formato-cm.ts',
        '    c.addEventListener("mousedown", (e) => {\n      e.preventDefault();\n    });\n', ''),
    'formato: el clic en la casilla no escribe': ('src/editor/formato-cm.ts',
        'if (cambio) vista.dispatch(', 'if (false) vista.dispatch('),
    'formato: la casilla no sabe del solo lectura': ('src/editor/formato-cm.ts',
        'c.disabled = this.soloLectura;', 'c.disabled = false;'),
    'formato: el solo lectura no vuelve a dibujar': ('src/editor/formato-cm.ts',
        'tr.startState.readOnly !== tr.state.readOnly', 'false'),
    'formato: una casilla se quita al marcarla': ('src/editor/formato-cm.ts',
        '        if (e.tipo === "casilla" && desdeA > o.desde && hastaA < o.hasta) return;\n', ''),
    'formato: una casilla rota se dibuja': ('src/editor/formato-cm.ts',
        'if (CASILLAS.has(casilla as "[ ]") && !enSuLinea(e)) {', 'if (!enSuLinea(e)) {'),
    'formato: la viñeta, dibujada también en su línea': ('src/editor/formato-cm.ts',
        'if (!enSuLinea(e)) ocultos.push(VINETA', 'if (true) ocultos.push(VINETA'),
    'formato: el enlace sin su destino de título': ('src/editor/formato-cm.ts',
        'attributes: destino ? { title: destino } : {},', 'attributes: {},'),
    'formato: el destino del enlace no se mueve': ('src/editor/formato-cm.ts',
        'destino: e.destino && mover(e.destino)', 'destino: e.destino'),
    # Formato a la vista: las órdenes de formato (src/editor/ordenes-cm.ts) y la barra (src/editor/barra.ts)
    'órdenes: con el modo quitado, escriben': ('src/editor/ordenes-cm.ts',
        'return estadoFormato(state)?.activo === true && !state.readOnly;', 'return !state.readOnly;'),
    'órdenes: en solo lectura, escriben': ('src/editor/ordenes-cm.ts',
        'return estadoFormato(state)?.activo === true && !state.readOnly;', 'return estadoFormato(state)?.activo === true;'),
    'órdenes: un énfasis no se quita': ('src/editor/ordenes-cm.ts',
        '      if (e) {\n', '      if (false) {\n'),
    'órdenes: se quita un énfasis de otra clase': ('src/editor/ordenes-cm.ts',
        'x.tipo === "enfasis" && x.clase === clase &&', 'x.tipo === "enfasis" &&'),
    'órdenes: se envuelve con los espacios de los bordes': ('src/editor/ordenes-cm.ts',
        'const desde = rango.from + (texto.length - texto.trimStart().length);', 'const desde = rango.from;'),
    'órdenes: se envuelven varias líneas': ('src/editor/ordenes-cm.ts',
        '      if (texto.includes("\\n")) return { range: rango };\n', ''),
    'órdenes: estrellas sin espacio son un encabezado': ('src/editor/ordenes-cm.ts',
        'return sigue === " " ? n : 0;', 'return n;'),
    'órdenes: un * sin sangría es una viñeta': ('src/editor/ordenes-cm.ts',
        '!(v === "*" && s > 0)', '!(v === "*")'),
    'órdenes: la viñeta con número no pasa a «-»': ('src/editor/ordenes-cm.ts',
        'if (v?.ordenada) return', 'if (false) return'),
    'órdenes: la casilla de un elemento no se marca': ('src/editor/ordenes-cm.ts',
        'return cambioCasilla(doc, tras) ?? {', 'return {'),
    'barra: el botón se lleva el foco': ('src/editor/barra.ts',
        '    b.addEventListener("mousedown", (e) => {\n      e.preventDefault();\n    });\n', ''),
    'barra: se ve con el modo quitado': ('src/editor/barra.ts',
        'contenedor.hidden = !activo;', 'contenedor.hidden = false;'),
    'barra: no se desactiva en solo lectura': ('src/editor/barra.ts',
        'b.disabled = soloLectura;', 'b.disabled = false;'),
    'barra: el atajo de aria sin Control': ('src/editor/barra.ts',
        'p === "Mod" ? "Control"', 'p === "Mod" ? "Mod"'),
    # Formato a la vista: el enlace a otro nodo (ordenes-cm.ts, difuso.ts, buscador-nodos.ts, barra.ts)
    'enlace: «]]» en la descripción, tal cual': ('src/editor/ordenes-cm.ts',
        '    .replace(/\\](?=\\])/g, `]${ANCHO_CERO}`)\n', ''),
    'enlace: un «]» al final de la descripción, tal cual': ('src/editor/ordenes-cm.ts',
        '    .replace(/\\]$/, `]${ANCHO_CERO}`);', '    ;'),
    'enlace: la descripción en varias líneas': ('src/editor/ordenes-cm.ts',
        '    .replace(/\\s*[\\r\\n]+\\s*/g, " ")\n', ''),
    'enlace: el destino sin escapar': ('src/editor/ordenes-cm.ts',
        'barras + barras + (c ? `\\\\${c}` : "")', 'barras + c'),
    'enlace: las barras del final del destino sin doblar': ('src/editor/ordenes-cm.ts',
        '/(\\\\*)([[\\]]|$)/g', '/(\\\\*)([[\\]])/g'),
    'enlace: un ID con un salto de línea se enlaza': ('src/editor/ordenes-cm.ts',
        '  if (/[\\r\\n]/.test(id)) return null;\n', ''),
    'enlace: sin selección, sin el título': ('src/editor/ordenes-cm.ts',
        'textoDeEnlace(nodo, envolver ? seleccion : nodo.titulo)', 'textoDeEnlace(nodo, seleccion)'),
    'enlace: una selección de varias líneas se envuelve': ('src/editor/ordenes-cm.ts',
        'const envolver = !conCorchetes && !r.empty && !seleccion.includes("\\n");',
        'const envolver = !conCorchetes && !r.empty;'),
    'enlace: sin el ID cuando no hay título': ('src/editor/ordenes-cm.ts',
        ' || descripcionDeEnlace(nodo.id)}', '}'),
    'enlace: Ctrl+K con el modo quitado': ('src/editor/ordenes-cm.ts',
        '  if (!puede(vista.state)) return false;\n', ''),
    # lo que se enlaza es lo seleccionado al abrir el buscador (ordenes.spec.ts: «cuenta lo
    # seleccionado al abrir el buscador…»; Firefox, con la máquina cargada, la dejaba al principio)
    'enlace: al cerrar el buscador, la selección del editor de ese momento': ('src/editor/ordenes-cm.ts',
        'vista.dispatch({ selection: seleccion, effects: guardarSeleccion.of(null) });',
        'vista.dispatch({ effects: guardarSeleccion.of(null) });'),
    'enlace: no se guarda la selección al abrir el buscador': ('src/editor/ordenes-cm.ts',
        'guardarSeleccion.of(vista.state.selection),', 'guardarSeleccion.of(null),'),
    'enlace: la selección guardada no se mueve con lo escrito': ('src/editor/ordenes-cm.ts',
        'return valor && tr.docChanged ? valor.map(tr.changes) : valor;', 'return valor;'),
    # también con «[[» (ordenes.spec.ts: «con «[[», el editor vuelve a la selección…»)
    'enlace: «[[» no guarda la selección al abrir el buscador': ('src/editor/ordenes-cm.ts',
        'effects: [guardarSeleccion.of(vista.state.selection), ponerCorchetes.of(corchetes)]',
        'effects: [guardarSeleccion.of(corchetes === null ? vista.state.selection : null), '
        'ponerCorchetes.of(corchetes)]'),
    'enlace: deshacer junta el enlace con lo que se teclea después': ('src/editor/ordenes-cm.ts',
        '        annotations: isolateHistory.of("full"),\n', ''),
    # «[[» (ordenes-cm.ts)
    '«[[»: los corchetes no se cambian por el enlace': ('src/editor/ordenes-cm.ts',
        'const conCorchetes = corchetes !== null && state.sliceDoc(corchetes, corchetes + 2) === "[[";',
        'const conCorchetes = false;'),
    '«[[»: se cambia lo que haya donde estaban': ('src/editor/ordenes-cm.ts',
        'corchetes !== null && state.sliceDoc(corchetes, corchetes + 2) === "[[";',
        'corchetes !== null;'),
    '«[[»: su sitio no sigue a los cambios': ('src/editor/ordenes-cm.ts',
        'return tr.changes.mapPos(valor, 1, MapMode.TrackDel);', 'return valor;'),
    '«[[»: Escape los deja esperando': ('src/editor/ordenes-cm.ts',
        'if (!hecho && vista.state.field(corchetesPendientes, false) != null) {', 'if (false) {'),
    '«[[»: el foco no vuelve al editor': ('src/editor/ordenes-cm.ts',
        '    vista.focus();\n  });\n  return true;', '  });\n  return true;'),
    '«[[»: pegar abre el buscador': ('src/editor/ordenes-cm.ts',
        'if (!tr.docChanged || !tr.isUserEvent("input.type")) return null;',
        'if (!tr.docChanged) return null;'),
    '«[[»: un «[» solo abre el buscador': ('src/editor/ordenes-cm.ts',
        'return tr.state.sliceDoc(r.head - 2, r.head) === "[[" ? r.head - 2 : null;',
        'return r.head - 2;'),
    '«[[»: sin mirar dónde queda el cursor': ('src/editor/ordenes-cm.ts',
        'if (!r.empty || r.head !== i.hasta || r.head < 2) return null;',
        'if (r.head < 2) return null;'),
    '«[[»: teclearlos no abre el buscador': ('src/editor/ordenes-cm.ts',
        '            abrirEnlace(u.view, elegir, corchetes);\n', ''),
    # la búsqueda difusa (difuso.ts)
    'difuso: con acentos': ('src/editor/difuso.ts',
        '.normalize("NFKD").replace(MARCAS, "")', '.normalize("NFKD")'),
    'difuso: sin la compatibilidad de Unicode': ('src/editor/difuso.ts',
        '.normalize("NFKD").replace(MARCAS, "")', '.normalize("NFD").replace(MARCAS, "")'),
    'difuso: con mayúsculas ASCII': ('src/editor/difuso.ts',
        'if (n >= 0x41 && n <= 0x5a) return String.fromCharCode(n + 32);', ''),
    'difuso: con mayúsculas fuera de ASCII': ('src/editor/difuso.ts',
        'c.toLowerCase().normalize("NFKD")', 'c.normalize("NFKD")'),
    'difuso: un tabulador no separa palabras': ('src/editor/difuso.ts',
        '(n >= 0x09 && n <= 0x0d) || n === 0x20 ? " " : c', 'c'),
    'difuso: cualquier carácter empieza una palabra': ('src/editor/difuso.ts',
        'inicio[k] = anterior ? 0 : 1;', 'inicio[k] = 1;'),
    'difuso: la marca suelta no se resalta con su letra': ('src/editor/difuso.ts',
        '      for (let k = hasta.length - 1; k >= 0 && hasta[k] === ultimo; k--) hasta[k] = fin;\n', ''),
    'difuso: la máscara del texto sin normalizar': ('src/editor/difuso.ts',
        'mascara: mascaraDe(norma) };', 'mascara: mascaraDe(original) };'),
    'difuso: la máscara de lo resaltado sin normalizar': ('src/editor/difuso.ts',
        '    mascara: mascaraDe(norma),\n', '    mascara: mascaraDe(original),\n'),
    'difuso: la máscara de un campo descarta lo que casa': ('src/editor/difuso.ts',
        '(c.mascara & ~t.mascara) !== 0', '(c.mascara & t.mascara) !== 0'),
    'difuso: la máscara de un nodo descarta lo que casa': ('src/editor/difuso.ts',
        '(c.mascara & ~(mascaras[k] ?? 0)) !== 0', '(c.mascara & (mascaras[k] ?? 0)) !== 0'),
    'difuso: sin el nivel «empieza»': ('src/editor/difuso.ts',
        'if (t.norma.startsWith(q)) {', 'if (false) {'),
    'difuso: sin el nivel «empieza una palabra»': ('src/editor/difuso.ts',
        'const i = alInicioDePalabra(t, q);', 'const i = -1;'),
    'difuso: varias palabras, sin mirar dónde empiezan': ('src/editor/difuso.ts',
        'palabras.map((p) => alInicioDePalabra(t, p))', 'palabras.map(() => -1)'),
    'difuso: varias palabras dentro, sin buscar cada una': ('src/editor/difuso.ts',
        'palabras.map((p) => t.norma.indexOf(p))', 'palabras.map(() => -1)'),
    'difuso: sin subsecuencia': ('src/editor/difuso.ts',
        '  if (fin < 0) return null;\n  const posiciones', '  if (true) return null;\n  const posiciones'),
    'difuso: la subsecuencia sin mirar lo junta que está': ('src/editor/difuso.ts',
        'puntos: fin - primera', 'puntos: 0'),
    'difuso: el ID como subsecuencia': ('src/editor/difuso.ts',
        'casar(cf.texto, c, { subsecuencia: cf.campo !== "id" })', 'casar(cf.texto, c, { subsecuencia: true })'),
    'difuso: un alias antes que el título': ('src/editor/difuso.ts',
        '{ titulo: 0, alias: 1, etiqueta: 2, id: 3 }', '{ titulo: 1, alias: 0, etiqueta: 2, id: 3 }'),
    'difuso: una etiqueta antes que un alias': ('src/editor/difuso.ts',
        '{ titulo: 0, alias: 1, etiqueta: 2, id: 3 }', '{ titulo: 0, alias: 2, etiqueta: 1, id: 3 }'),
    'difuso: los empates en el orden de la lista': ('src/editor/difuso.ts',
        '(a, b) => colacion.compare(a.titulo, b.titulo) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),',
        '() => 0,'),
    'difuso: los empates sin el ID': ('src/editor/difuso.ts',
        'colacion.compare(a.titulo, b.titulo) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)',
        'colacion.compare(a.titulo, b.titulo)'),
    'difuso: el orden alfabético, el inglés': ('src/editor/difuso.ts',
        'new Intl.Collator("es",', 'new Intl.Collator("en",'),
    'difuso: la lista se prepara cada vez': ('src/editor/difuso.ts',
        '  if (hecha) return hecha;\n', ''),
    'difuso: sin tope de resultados': ('src/editor/difuso.ts',
        '.subarray(0, maximo)', '.subarray(0)'),
    'difuso: sin consulta, sin tope': ('src/editor/difuso.ts',
        '.slice(0, maximo)', '.slice(0)'),
    # el buscador (buscador-nodos.ts)
    'buscador: las flechas no mueven': ('src/editor/buscador-nodos.ts',
        '      activo = (activo + paso + resultados.length) % resultados.length;\n', ''),
    'buscador: Intro no elige': ('src/editor/buscador-nodos.ts',
        '      if (r) cerrar(r.nodo);\n', ''),
    'buscador: Tab no elige': ('src/editor/buscador-nodos.ts',
        'e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)', 'e.key === "Enter"'),
    'buscador: sin la opción activa para el lector de pantalla': ('src/editor/buscador-nodos.ts',
        'entrada.setAttribute("aria-activedescendant",', 'entrada.setAttribute("data-activa",'),
    'buscador: aria-expanded sin resultados': ('src/editor/buscador-nodos.ts',
        'String(resultados.length > 0)', 'String(true)'),
    'buscador: no dice que la lista se está cargando': ('src/editor/buscador-nodos.ts',
        '      nodos === null\n        ? "Cargando la lista de páginas…"', '      false\n        ? "Cargando la lista de páginas…"'),
    'buscador: no dice que nada coincide': ('src/editor/buscador-nodos.ts',
        '? "Ninguna página coincide."', '? ""'),
    'buscador: no busca otra vez cuando llega la lista': ('src/editor/buscador-nodos.ts',
        'fuente.oir(pintar)', 'fuente.oir(() => undefined)'),
    'buscador: sin resaltar lo que casó': ('src/editor/buscador-nodos.ts',
        'documento.createElement("mark")', 'documento.createElement("span")'),
    'buscador: no dice que casó un alias': ('src/editor/buscador-nodos.ts',
        'return [titulo, documento.createTextNode(" "), via];', 'return [titulo];'),
    'barra: sin el botón del enlace': ('src/editor/barra.ts',
        '  if (elegirNodo)\n    botones.push(', '  if (false)\n    botones.push('),
    # el guion de tramas de C (pruebas/datos/c-script-v3.json)
    'guion C: otra identidad cierra con 4401': ('pruebas/datos/c-script-v3.json',
        '"code": 4403', '"code": 4401'),
    'guion C: ticket_invalid sin kind': ('pruebas/datos/c-script-v3.json',
        '"kind": "ticket_invalid"', '"type": "ticket_invalid"'),
    # Formato a la vista: las tablas (formato.ts, formato-cm.ts, ordenes-cm.ts)
    'tablas: sin filas': ('src/mae-org/formato.ts',
        'elementos.push(...filas(t, i));', 'void filas(t, i);'),
    'tablas: una cabecera sin regla': ('src/mae-org/formato.ts',
        'cabecera: primeraRegla > 0 && k < primeraRegla', 'cabecera: k === 0'),
    'tablas: los marcadores de un énfasis como barras': ('src/mae-org/formato.ts',
        'h.fin <= ultima.fila.fin &&\n          texto.slice(aUtf16(h.inicio), aUtf16(h.fin)) === "|"', 'h.fin <= ultima.fila.fin'),
    'tablas: la regla dibujada también en su línea': ('src/editor/formato-cm.ts',
        'if (e.regla && e.hasta > e.desde && !enSuLinea(e))', 'if (e.regla && e.hasta > e.desde)'),
    'tablas: un elemento vacío tras un cambio se queda': ('src/editor/formato-cm.ts',
        'if (!tocado && movido.desde < movido.hasta) fuera.push(movido);', 'if (!tocado) fuera.push(movido);'),
    'tablas: Tab sin alinear': ('src/editor/ordenes-cm.ts',
        'let alineadas = alinearTabla(lineas);', 'let alineadas = [...lineas];'),
    'tablas: Tab en la última celda sin fila nueva': ('src/editor/ordenes-cm.ts',
        'if (destino >= orden.length) {', 'if (false) {'),
    'tablas: el ancho en unidades UTF-16, no en grafemas': ('src/editor/ordenes-cm.ts',
        'Array.from(grafemas.segment(s)).length', 's.length'),
    'tablas: una «|» sola tiene una celda': ('src/editor/ordenes-cm.ts',
        '  if (interior === "") return [];\n', ''),
    'tablas: Tab fuera de una tabla': ('src/editor/ordenes-cm.ts',
        'if (!esLineaDeTabla(actual.text)) return false;', ''),
    'tablas: la tabla de la barra, siempre en la línea': ('src/editor/ordenes-cm.ts',
        'const vacia = linea.text.trim() === "";', 'const vacia = true;'),
    # el resaltado por sección: resaltado.ts, resaltado-cm.ts y el Worker
    'sección: siempre entero': ('src/mae-org/resaltado.ts',
        'return (tocado && this.porSeccion(texto, tocado)) || this.entero(texto);', 'return this.entero(texto);'),
    'sección: la contención sin el principio': ('src/mae-org/resaltado.ts',
        'x.inicio <= tocado.desde && tocado.hasta <= x.fin', 'tocado.hasta <= x.fin'),
    'sección: sin el eol de la sección': ('src/mae-org/resaltado.ts',
        'section: sec.info, file: this.file', 'section: { ...sec.info, eol: 0 }, file: this.file'),
    'sección: la longitud de antes sin comprobar': ('src/mae-org/resaltado.ts',
        'viejo.length !== tocado.longitudAntes', 'false'),
    'sección: las siguientes sin mover (en UTF-16)': ('src/mae-org/resaltado.ts',
        '{ info: x.info, inicio: x.inicio + deltaUtf16, fin: x.fin + deltaUtf16 }', '{ info: x.info, inicio: x.inicio, fin: x.fin }'),
    'sección: lo que pide entero, por sección': ('src/mae-org/resaltado.ts',
        'if (!("spans" in r)) return undefined;', 'if (!("spans" in r)) return { completo: false, desde: 0, hasta: 0, decoraciones: [] };'),
    'resaltado: el encabezado no crece por el final': ('src/editor/resaltado-cm.ts',
        'inclusiveEnd: d.clase === "org-headline"', 'inclusiveEnd: false'),
    'resaltado: la región sin quitar lo de antes': ('src/editor/resaltado-cm.ts',
        'filter: (de, a) => !(de >= desde && a <= hasta),', 'filter: () => true,'),
    'resaltado: sin decir qué se tocó': ('src/editor/resaltado-cm.ts',
        'cambios && tocadoPor(cambios)', 'null'),
    'resaltado: lo escrito desde el envío no se acumula': ('src/editor/resaltado-cm.ts',
        '    if (this.desdeElEnvio) this.desdeElEnvio = this.desdeElEnvio.compose(cambios);\n', ''),
    'worker: un resaltado nuevo en cada petición': ('src/mae-org/worker.ts',
        'let d = documentos.get(id);', 'let d: ResaltadoPorSeccion | undefined;'),
    # carga y huella
    "huella sin comprobar": ("src/mae-org/cargar.ts",
        "if (huella !== WASM_SHA256) {", "if (false) {"),
    "huella fijada distinta": ("src/mae-org/huella.ts",
        'export const WASM_SHA256 = "', 'export const WASM_SHA256 = "0'),
    # mae-crypto (vendor/mae-crypto/): lo que fija fijado.env es lo que hay en vendor/
    "mae-crypto: huella fijada distinta": ("vendor/mae-crypto/fijado.env",
        "WASM_SHA256=6c12fa3e", "WASM_SHA256=0c12fa3e"),
    "mae-crypto: tamaño fijado distinto": ("vendor/mae-crypto/fijado.env",
        "WASM_BYTES=538339", "WASM_BYTES=538340"),
    "mae-crypto: otra etiqueta fijada": ("vendor/mae-crypto/fijado.env",
        "ETIQUETA=mae-crypto-v0.5.0", "ETIQUETA=mae-crypto-v0.5.1"),
    "instancia los bytes de quien llama": ("src/mae-org/cargar.ts",
        "return instantiate(copia);", "return instantiate(bytes);"),
    "el Worker instancia sin comprobar": ("src/mae-org/worker.ts",
        "return cargarMaeOrg(await r.arrayBuffer());",
        "return (await import(\"mae-org\")).instantiate(await r.arrayBuffer());"),
    "el Worker no reintenta tras un fallo": ("src/mae-org/worker.ts",
        "if (!(e instanceof HuellaIncorrecta)) maeOrg = undefined;", "void HuellaIncorrecta;"),
    "el Worker reintenta una huella incorrecta": ("src/mae-org/worker.ts",
        "if (!(e instanceof HuellaIncorrecta)) maeOrg = undefined;", "maeOrg = undefined;"),
    "anclas por título": ("src/mae-org/componer.ts",
        "resolver: { targets: entrada.enlaces },",
        'resolver: { targets: entrada.enlaces },\n    render: { headline_ids: "slug" },'),
    # posiciones
    "límite de 1 byte": ("src/mae-org/posiciones.ts",
        "  if (c < 0x80) return { bytes: 1, unidades: 1 };", "  if (c <= 0x80) return { bytes: 1, unidades: 1 };"),
    "límite de 2 bytes": ("src/mae-org/posiciones.ts",
        "  if (c < 0x800) return { bytes: 2, unidades: 1 };", "  if (c <= 0x800) return { bytes: 2, unidades: 1 };"),
    "4 bytes contados como 3": ("src/mae-org/posiciones.ts",
        "return { bytes: 4, unidades: 2 };", "return { bytes: 3, unidades: 2 };"),
    "un sustituto alto suelto como un par": ("src/mae-org/posiciones.ts",
        "    if (d >= 0xdc00 && d <= 0xdfff) return { bytes: 4, unidades: 2 };", "    return { bytes: 4, unidades: 2 };"),
    "el atajo ASCII para cualquier texto": ("src/mae-org/posiciones.ts",
        "  if (total === texto.length) {", "  if (true) {"),
    "el atajo ASCII acepta lo de fuera": ("src/mae-org/posiciones.ts",
        "      if (!Number.isInteger(byte) || byte < 0 || byte > total) throw fuera(byte);\n", ""),
    "el atajo ASCII acepta no enteros": ("src/mae-org/posiciones.ts",
        "if (!Number.isInteger(byte) || byte < 0 || byte > total) throw fuera(byte);",
        "if (byte < 0 || byte > total) throw fuera(byte);"),
    "un sustituto alto al final como un par": ("src/mae-org/posiciones.ts",
        "    if (d >= 0xdc00 && d <= 0xdfff) return { bytes: 4, unidades: 2 };",
        "    if (Number.isNaN(d) || (d >= 0xdc00 && d <= 0xdfff)) return { bytes: 4, unidades: 2 };"),
    "un sustituto bajo como si fuera alto": ("src/mae-org/posiciones.ts",
        "  if (c >= 0xd800 && c <= 0xdbff) {", "  if (c >= 0xd800 && c <= 0xdfff) {"),
    "no rechaza bytes a medias": ("src/mae-org/posiciones.ts",
        "    if (u === undefined || u === NO_ES_LIMITE) throw fuera(byte);", "    if (u === undefined) throw fuera(byte);"),
    "sin el último límite": ("src/mae-org/posiciones.ts",
        "  tabla[total] = texto.length;\n", ""),
    # composición
    # La página del lector no pide imágenes (la frontera): con ellas, un src de fuera.
    "imágenes en la composición": ("src/mae-org/componer.ts",
        "resolver: { targets: entrada.enlaces },",
        'resolver: { targets: entrada.enlaces },\n    render: { images: true },'),
    "sin mapa de enlaces": ("src/mae-org/componer.ts",
        "resolver: { targets: entrada.enlaces },", "resolver: { targets: {} },"),
    "el Worker compone con otras entradas": ("src/mae-org/worker.ts",
        "resultado: componer(m, p.entrada)", "resultado: componer(m, { ...p.entrada, enlaces: {} })"),
    # resaltado
    "resaltado en bytes": ("src/mae-org/resaltado.ts",
        "decoraciones.push({ desde: aUtf16(inicio), hasta: aUtf16(fin), clase });",
        "decoraciones.push({ desde: inicio, hasta: fin, clase });"),
    "clase sin minúsculas": ("src/mae-org/resaltado.ts",
        "tipo.toLowerCase().replaceAll", "tipo.replaceAll"),
    "clase sin guiones": ("src/mae-org/resaltado.ts",
        '.replaceAll("_", "-")', ""),
    "tramos vacíos": ("src/mae-org/resaltado.ts",
        "if (fin > inicio) decoraciones.push(", "if (fin >= inicio) decoraciones.push("),
    "sin comprobar el orden": ("src/mae-org/resaltado.ts",
        "if (!enOrden(decoraciones)) decoraciones.sort(", "if (false) decoraciones.sort("),
    "enOrden acepta un hijo antes que su padre": ("src/mae-org/resaltado.ts",
        "if (b.desde < a.desde || (b.desde === a.desde && b.hasta > a.hasta)) return false;",
        "if (b.desde < a.desde) return false;"),
    "a igual inicio, el corto primero": ("src/mae-org/resaltado.ts",
        "a.desde - b.desde || b.hasta - a.hasta", "a.desde - b.desde || a.hasta - b.hasta"),
    "a igual tramo, por clase": ("src/mae-org/resaltado.ts",
        "a.desde - b.desde || b.hasta - a.hasta", "a.desde - b.desde || b.hasta - a.hasta || a.clase.localeCompare(b.clase)"),
    "acepta lo que no son tríos": ("src/mae-org/resaltado.ts",
        "if (spans.length % 3 !== 0) {", "if (false) {"),
    "acepta un tipo fuera de kinds": ("src/mae-org/resaltado.ts",
        "if (clase === undefined) {", "if (false) {"),
    "acepta un tramo al revés": ("src/mae-org/resaltado.ts",
        "if (fin < inicio) {", "if (false) {"),
    # Worker y cliente
    "el Worker oculta los errores": ("src/mae-org/worker.ts",
        "      ok: false,\n", "      ok: true,\n      resultado: [],\n"),
    "identificador repetido": ("src/mae-org/cliente.ts",
        "const id = this.siguiente++;", "const id = 1;"),
    "respuestas por orden de llegada": ("src/mae-org/cliente.ts",
        "const p = this.pendientes.get(r.id);",
        "const p = this.pendientes.values().next().value;\n"
        "      if (p) this.pendientes.delete([...this.pendientes.keys()][0] ?? 0);"),
    "un fallo del Worker no rechaza": ("src/mae-org/cliente.ts",
        "this.morir(new Error(`el Worker de mae-org falló: ${evento.message}`));", "void evento;"),
    "terminar no rechaza": ("src/mae-org/cliente.ts",
        'this.morir(new Error("el Worker de mae-org se terminó"));', ""),
    "muerto sigue enviando": ("src/mae-org/cliente.ts",
        "if (this.muerto) return Promise.reject(this.muerto);", ""),
    "un envío fallido queda pendiente": ("src/mae-org/cliente.ts",
        "        this.pendientes.delete(id);\n", ""),
    # el mapa de enlaces (la misma entrada para la vista previa y el lector)
    "el mapa de enlaces sin codificar el identificador": ("src/mae-org/enlaces.ts",
        "return `/${encodeURIComponent(id)}`;", "return `/${id}`;"),
    "el mapa de enlaces con los nodos sin URL": ("src/mae-org/enlaces.ts",
        "      .filter((n) => tieneUrl(n.id))\n", ""),
    "el mapa de enlaces sin título": ("src/mae-org/enlaces.ts",
        "{ href: hrefNodo(n.id), title: n.titulo }", "{ href: hrefNodo(n.id) }"),
    # el marco de la vista previa del editor (src/editor/vista-previa.ts), en el navegador
    "el marco pierde lo pintado antes de cargar": ("src/editor/vista-previa.ts",
        '      plegar(doc);\n    });\n    escribir();\n',
        '      plegar(doc);\n    });\n'),
    "el sandbox del marco deja enviar": ("src/editor/vista-previa.ts",
        'export const SANDBOX_MARCO = "allow-same-origin";', 'export const SANDBOX_MARCO = "allow-same-origin allow-forms";'),
    "el sandbox del marco deja abrir ventanas": ("src/editor/vista-previa.ts",
        'export const SANDBOX_MARCO = "allow-same-origin";',
        'export const SANDBOX_MARCO = "allow-same-origin allow-popups allow-popups-to-escape-sandbox";'),
    "la CSP del marco deja enviar": ("src/editor/vista-previa.ts",
        " form-action 'none';", ""),
    "la CSP del marco deja pedir": ("src/editor/vista-previa.ts",
        '"default-src \'none\'; style-src', '"default-src *; style-src'),
    "el marco no lleva los clics": ("src/editor/vista-previa.ts",
        "      ev.preventDefault();\n      const d = destinoDelClic", "      return;\n      const d = destinoDelClic"),
    "el marco abre con opener": ("src/editor/vista-previa.ts",
        'window.open(d.url, "_blank", "noopener,noreferrer")', 'window.open(d.url, "_blank")'),
    "las notas no se desplazan dentro": ("src/editor/vista-previa.ts",
        'if (d?.tipo === "dentro") irA(doc, doc.getElementById(d.id));', 'if (d?.tipo === "dentro") void 0;'),
    "los enlaces SVG no se llevan": ("src/editor/vista-previa.ts",
        ' ?? n.getAttributeNS?.(XLINK, "href")', ""),
    "el marco escribe donde se fue": ("src/editor/vista-previa.ts",
        'return doc?.URL === "about:srcdoc" ? doc : undefined;', "return doc ?? undefined;"),
    "el marco no vuelve a su documento": ("src/editor/vista-previa.ts",
        "      marco.srcdoc = htmlDeVistaPrevia(documentoVistaPrevia());\n      return;", "      return;"),
    "la CSP del marco deja cambiar la base": ("src/editor/vista-previa.ts",
        " base-uri 'none'", ""),
    "el espacio antes de # no se quita": ("src/editor/vista-previa.ts",
        "const href = enlace?.trim();", "const href = enlace;"),
    "el marco escribe sin cuerpo": ("src/editor/vista-previa.ts",
        "    if (!doc || !cuerpo || ultimo === undefined) return;\n", "    if (!doc || ultimo === undefined) return;\n"),
    "solo los <a> y <area> se llevan": ("src/editor/vista-previa.ts",
        "    if (n.nodeType !== 1) continue;\n", '    if (n.nodeType !== 1 || (n.localName !== "a" && n.localName !== "area")) continue;\n'),
    "el sandbox del marco deja ejecutar": ("src/editor/vista-previa.ts",
        'export const SANDBOX_MARCO = "allow-same-origin', 'export const SANDBOX_MARCO = "allow-scripts allow-same-origin'),
    # el formato a la vista: los elementos (src/mae-org/formato.ts), en el Worker, y en
    # CodeMirror (src/editor/formato-cm.ts: la lógica, en las unitarias; el plugin, en el navegador)
    "formato con post_blank": ("src/mae-org/formato.ts",
        "maeOrg.syntax({ text: texto, post_blank: false })", "maeOrg.syntax({ text: texto })"),
    "formato en bytes": ("src/mae-org/formato.ts",
        "    desde: aUtf16(inicio),\n    hasta: aUtf16(fin),", "    desde: inicio,\n    hasta: fin,"),
    "formato: un énfasis sin sus marcadores se toca": ("src/mae-org/formato.ts",
        "if (!abre || !cierra) return;", "if (!abre && !cierra) return;"),
    "formato: el cierre por donde empieza": ("src/mae-org/formato.ts",
        "porFin.set(t.fin, t);", "porFin.set(t.inicio, t);"),
    "formato: el encabezado oculta solo las estrellas": ("src/mae-org/formato.ts",
        "const fin = siguiente && EN_LA_LINEA.has(siguiente.tipo) ? siguiente.inicio : t.fin;",
        "const fin = t.fin;"),
    "formato: el encabezado oculta hasta otra línea": ("src/mae-org/formato.ts",
        "siguiente && EN_LA_LINEA.has(siguiente.tipo) ?", "siguiente ?"),
    "formato: tras las estrellas, sin la palabra clave": ("src/mae-org/formato.ts",
        '  "TODO_KEYWORD",\n', ""),
    "formato: tras las estrellas, sin la prioridad": ("src/mae-org/formato.ts",
        '  "PRIORITY",\n', ""),
    "formato: tras las estrellas, sin COMMENT": ("src/mae-org/formato.ts",
        '  "COMMENT_MARKER",\n', ""),
    "formato: tras las estrellas, sin el título": ("src/mae-org/formato.ts",
        '  "HEADLINE_TITLE",\n', ""),
    "formato: tras las estrellas, sin las etiquetas": ("src/mae-org/formato.ts",
        '  "TAGS",\n', ""),
    "formato: todos los encabezados de nivel 1": ("src/mae-org/formato.ts",
        "nivel: t.fin - t.inicio,", "nivel: 1,"),
    "formato: la negrita como cursiva": ("src/mae-org/formato.ts",
        'BOLD: "negrita",', 'BOLD: "cursiva",'),
    "formato: la cursiva como negrita": ("src/mae-org/formato.ts",
        'ITALIC: "cursiva",', 'ITALIC: "negrita",'),
    "formato: el subrayado como tachado": ("src/mae-org/formato.ts",
        'UNDERLINE: "subrayado",', 'UNDERLINE: "tachado",'),
    "formato: el tachado como subrayado": ("src/mae-org/formato.ts",
        'STRIKE_THROUGH: "tachado",', 'STRIKE_THROUGH: "subrayado",'),
    "formato: el código como literal": ("src/mae-org/formato.ts",
        'CODE: "codigo",', 'CODE: "literal",'),
    "formato: el literal como código": ("src/mae-org/formato.ts",
        'VERBATIM: "literal",', 'VERBATIM: "codigo",'),
    "formato: acepta lo que no son tríos": ("src/mae-org/formato.ts",
        "if (spans.length % 3 !== 0) {", "if (false) {"),
    "formato: acepta un tipo fuera de kinds": ("src/mae-org/formato.ts",
        "if (tipo === undefined) throw", "if (false) throw"),
    "formato: acepta un tramo al revés": ("src/mae-org/formato.ts",
        "if (fin < inicio) {", "if (false) {"),
    "el Worker no da el formato": ("src/mae-org/worker.ts",
        "resultado: formato(m, p.texto)", "resultado: []"),
    "el cliente pide el resaltado por el formato": ("src/mae-org/cliente.ts",
        'this.pedir({ op: "formato", texto })', 'this.pedir({ op: "resaltar", texto })'),
    "formato: revela solo dentro, sin los bordes": ("src/editor/formato-cm.ts",
        "const dentro = (p: number) => p >= desde && p <= hasta;",
        "const dentro = (p: number) => p > desde && p < hasta;"),
    "formato: el ancla de la selección no revela": ("src/editor/formato-cm.ts",
        "const dentro = (p: number) => p >= desde && p <= hasta;\n  return seleccion.ranges.some((r) => dentro(r.anchor) || dentro(r.head))",
        "const dentro = (p: number) => p >= desde && p <= hasta;\n  return seleccion.ranges.some((r) => dentro(r.head))"),
    "formato: revela lo que cubre la selección": ("src/editor/formato-cm.ts",
        "const dentro = (p: number) => p >= desde && p <= hasta;\n  return seleccion.ranges.some((r) => dentro(r.anchor) || dentro(r.head))",
        "const dentro = (p: number) => p >= desde && p <= hasta;\n  return seleccion.ranges.some((r) => r.from <= hasta && r.to >= desde)"),
    "formato: solo revela el rango principal": ("src/editor/formato-cm.ts",
        "const dentro = (p: number) => p >= desde && p <= hasta;\n  return seleccion.ranges.some(", "const dentro = (p: number) => p >= desde && p <= hasta;\n  return [seleccion.main].some("),
    "formato: lo revelado se oculta igual": ("src/editor/formato-cm.ts",
        "    if (revelado) continue;\n", ""),
    "formato: los encabezados no se revelan": ("src/editor/formato-cm.ts",
        "revelado = enSuLinea(e);", "revelado = false;"),
    "formato: la casilla, dibujada también en su línea": ("src/editor/formato-cm.ts",
        'if (CASILLAS.has(casilla as "[ ]") && !enSuLinea(e)) {', 'if (CASILLAS.has(casilla as "[ ]")) {'),
    "formato: el encabezado y la lista se revelan solo en su marcado": ("src/editor/formato-cm.ts",
        "tocaLaSeleccion(seleccion, linea.from, linea.to)", "tocaLaSeleccion(seleccion, e.desde, e.hasta)"),
    "formato: el encabezado sin su papel": ("src/editor/formato-cm.ts",
        '          attributes: { role: "heading", "aria-level": String(e.nivel) },\n', ""),
    "formato: el nivel de accesibilidad con tope": ("src/editor/formato-cm.ts",
        '"aria-level": String(e.nivel)', '"aria-level": String(Math.min(e.nivel, 6))'),
    "formato: el estilo del encabezado sin tope": ("src/editor/formato-cm.ts",
        "cm-fmt-titulo-${String(Math.min(e.nivel, 6))}", "cm-fmt-titulo-${String(e.nivel)}"),
    "formato: lo oculto no es atómico": ("src/editor/formato-cm.ts",
        "    EditorView.atomicRanges.of((vista) => vista.state.field(c).ocultos),\n", ""),
    "formato: lo pintado es atómico": ("src/editor/formato-cm.ts",
        "vista.state.field(c).ocultos", "vista.state.field(c).decoraciones"),
    "formato: el modo quitado decora": ("src/editor/formato-cm.ts",
        "    if (!activo) return { activo, elementos: [], ...APAGADO };\n", ""),
    "formato: el modo no se lee al crear el estado": ("src/editor/formato-cm.ts",
        "activo: estado.facet(modoInicial)()", "activo: false"),
    "formato: los elementos no se mueven con lo escrito": ("src/editor/formato-cm.ts",
        "    if (tr.docChanged) elementos = moverElementos(elementos, tr.changes);\n", ""),
    "formato: lo escrito delante entra en el elemento": ("src/editor/formato-cm.ts",
        "desde: cambios.mapPos(t.desde, 1),", "desde: cambios.mapPos(t.desde, -1),"),
    "formato: lo escrito detrás entra en el elemento": ("src/editor/formato-cm.ts",
        "hasta: cambios.mapPos(t.hasta, -1),", "hasta: cambios.mapPos(t.hasta, 1),"),
    "formato: un elemento sin un marcador sigue": ("src/editor/formato-cm.ts",
        "    if (!tocado && movido.desde < movido.hasta) fuera.push(movido);", "    if (movido.desde < movido.hasta) fuera.push(movido);"),
    "formato: cambiar un marcador por otro del mismo largo no lo toca": ("src/editor/formato-cm.ts",
        ": desdeA < o.hasta && hastaA > o.desde", ": false"),
    "formato: el borrado no se recorta en un marcador oculto": ("src/editor/formato-cm.ts",
        "    recorteDeBorrados(c),\n", ""),
    "formato: el recorte hacia atrás, del lado equivocado": ("src/editor/formato-cm.ts",
        "    if (atras) desde = Math.max(desde, t);", "    if (atras) hasta = Math.min(hasta, f);"),
    "formato: el modo por omisión es el texto": ("src/editor/formato-cm.ts",
        'return almacen?.getItem(CLAVE_MODO) !== "texto";', 'return almacen?.getItem(CLAVE_MODO) === "formato";'),
    "formato: un almacén que falla apaga el formato": ("src/editor/formato-cm.ts",
        "el modo por omisión.\n    return true;", "el modo por omisión.\n    return false;"),
    "formato: leer localStorage que lanza rompe la página": ("src/editor/formato-cm.ts",
        "  try {\n    return g.localStorage;\n  } catch {\n    return undefined;\n  }", "  return g.localStorage;"),
    'formato: el código sin borde': ('src/editor/estilos.css',
        '  background: var(--highlight);\n  border: 1px solid var(--borde-control);\n',
        '  background: var(--highlight);\n'),
    "formato: el literal igual que el código": ("src/editor/estilos.css",
        ".cm-fmt-literal {\n  border-style: dashed;\n}\n", ""),
    "formato: el subrayado fino": ("src/editor/estilos.css",
        ".cm-fmt-subrayado {\n  text-decoration: underline;\n  text-decoration-thickness: 2px;\n",
        ".cm-fmt-subrayado {\n  text-decoration: underline;\n"),
    "formato: lo escrito en un borde quita el elemento": ("src/editor/formato-cm.ts",
        "? desdeA > o.desde && desdeA < o.hasta", "? desdeA >= o.desde && desdeA <= o.hasta"),
    "formato: cualquier transacción vuelve a decorar": ("src/editor/formato-cm.ts",
        "    if (!cambio) return valor;\n", ""),
    "formato: lo que llega no vuelve a decorar": ("src/editor/formato-cm.ts",
        "        elementos = e.value;\n        cambio = true;", "        elementos = e.value;"),
    "formato: cambiar de modo no vuelve a decorar": ("src/editor/formato-cm.ts",
        "        cambio ||= e.value !== activo;\n", ""),
    "formato: no pide al ponerse": ("src/editor/formato-cm.ts",
        "          control.iniciar();\n", ""),
    "formato: sigue pidiendo al quitarse": ("src/editor/formato-cm.ts",
        "          this.control.destruir();\n          this.control = undefined;\n", ""),
    "formato: no sigue lo escrito": ("src/editor/formato-cm.ts",
        "        this.control?.actualizar(u.docChanged, u.changes);\n", ""),
    "formato: la respuesta no se mueve con lo escrito": ("src/editor/formato-cm.ts",
        "ponerElementos.of(moverElementos(elementos, c))", "ponerElementos.of(elementos)"),
    "formato: el plugin destruido sigue poniendo": ("src/editor/formato-cm.ts",
        "      destroy(): void {\n        this.control?.destruir();\n      }",
        "      destroy(): void {\n        void this.control;\n      }"),
    "formato: el modo recordado no se lee": ("src/editor/formato-cm.ts",
        'return almacen?.getItem(CLAVE_MODO) !== "texto";', "return true;"),
    "formato: el modo se recuerda al revés": ("src/editor/formato-cm.ts",
        'activo ? "formato" : "texto"', 'activo ? "texto" : "formato"'),
    "formato: guardar sin localStorage, un error": ("src/editor/formato-cm.ts",
        '    almacen?.setItem(CLAVE_MODO, activo ? "formato" : "texto");\n  } catch {',
        '    almacen?.setItem(CLAVE_MODO, activo ? "formato" : "texto");\n  } catch (e) {\n    if (e) throw e;'),
    "formato: sin localStorage, un error": ("src/editor/formato-cm.ts",
        "    return almacen?.getItem(CLAVE_MODO) !== \"texto\";\n  } catch {",
        "    return almacen?.getItem(CLAVE_MODO) !== \"texto\";\n  } catch (e) {\n    if (e) throw e;"),
    # La configuración del servidor en producción (configuracion.ts, docs/despliegue.org): cada guarda,
    # y que el secreto no salga. Matan pruebas/unidad/bff-configuracion.test.ts.
    "config: una MAE_WEB_ desconocida se ignora": ("src/servicio/bff/configuracion.ts",
        '    if (k.startsWith("MAE_WEB_") && !conocidas.has(k) && !enlaceDeServicio(k, env[k] ?? ""))\n',
        "    if (false)\n"),
    "config: sin los enlaces de servicio de Kubernetes": ("src/servicio/bff/configuracion.ts",
        ' && !enlaceDeServicio(k, env[k] ?? ""))\n', ")\n"),
    "config: un emisor con «?» y sin consulta vale": ("src/servicio/bff/configuracion.ts",
        '    (conConsulta || (u.search === "" && !v.includes("?")))', '    (conConsulta || u.search === "")'),
    "config: una obligatoria vacía vale": ("src/servicio/bff/configuracion.ts",
        '    if (v === undefined || v === "") {\n', "    if (v === undefined) {\n"),
    "config: una opcional vacía se ignora": ("src/servicio/bff/configuracion.ts",
        '    if (v === "") problemas.push(', "    if (false) problemas.push("),
    "config: los topes de los enteros no se miran": ("src/servicio/bff/configuracion.ts",
        "    if (!(n >= tope.min && n <= tope.max)) {\n", "    if (Number.isNaN(n)) {\n"),
    "config: un origen http": ("src/servicio/bff/configuracion.ts",
        '  return u !== null && u.protocol === "https:" && u.origin === v && !conPuntoFinal(u);\n',
        "  return u !== null && u.origin === v && !conPuntoFinal(u);\n"),
    "config: un origen que no es exacto": ("src/servicio/bff/configuracion.ts",
        '  return u !== null && u.protocol === "https:" && u.origin === v && !conPuntoFinal(u);\n',
        '  return u !== null && u.protocol === "https:" && !conPuntoFinal(u);\n'),
    "config: el emisor o la audiencia, http": ("src/servicio/bff/configuracion.ts",
        '    u.protocol === "https:" &&\n    u.username === "" &&\n', '    u.username === "" &&\n'),
    "config: con usuario": ("src/servicio/bff/configuracion.ts",
        '    u.username === "" &&\n    u.password === "" &&\n', '    u.password === "" &&\n'),
    "config: con un fragmento vacío": ("src/servicio/bff/configuracion.ts", '    !v.includes("#") &&\n', ""),
    "config: el emisor, con consulta": ("src/servicio/bff/configuracion.ts",
        '    (conConsulta || (u.search === "" && !v.includes("?")))\n', "    true\n"),
    "config: el client_id sin mirar": ("src/servicio/bff/configuracion.ts",
        "  if (cliente !== null && !CLIENTE.test(cliente))\n", "  if (false)\n"),
    "config: la audiencia sin mirar": ("src/servicio/bff/configuracion.ts",
        "  if (audiencia !== null && !urlHttps(audiencia, true))\n", "  if (false)\n"),
    "config: el demonio sin mirar": ("src/servicio/bff/configuracion.ts",
        "  if (demonio !== null && !origenHttps(demonio))\n", "  if (false)\n"),
    "config: escuchar en un nombre": ("src/servicio/bff/configuracion.ts",
        "  if (direccion !== null && isIP(direccion) === 0)\n", '  if (direccion === "")\n'),
    "config: el puerto sin rango": ("src/servicio/bff/configuracion.ts",
        "  if (textoPuerto !== null && !(puerto >= 1 && puerto <= 65535))\n",
        "  if (textoPuerto !== null && Number.isNaN(puerto))\n"),
    "config: un número con ceros delante": ("src/servicio/bff/configuracion.ts",
        "const NUMERO = /^[1-9][0-9]{0,8}$/;", "const NUMERO = /^[0-9]{1,9}$/;"),
    "config: el editor, una ruta relativa": ("src/servicio/bff/configuracion.ts",
        "  if (construccion !== undefined && !isAbsolute(construccion))\n", "  if (false)\n"),
    "config: el fichero del secreto, una ruta relativa": ("src/servicio/bff/configuracion.ts",
        "  if (rutaSecreto !== null && !isAbsolute(rutaSecreto))\n", "  if (false)\n"),
    "config: arranca sin poder leer el secreto": ("src/servicio/bff/configuracion.ts",
        "      problemas.push(`${V.secreto}: no se puede leer el fichero${codigo(e)}`);\n",
        "      void e;\n"),
    "config: el mensaje de un fallo de E/S, entero": ("src/servicio/bff/configuracion.ts",
        '  return typeof c === "string" && /^E[A-Z]{1,20}$/.test(c) ? ` (${c})` : "";\n',
        "  return ` (${String((e as Error).message)})`;\n"),
    "config: el salto final no se quita": ("src/servicio/bff/configuracion.ts",
        '      else if (s.endsWith("\\n")) s = s.slice(0, -1);\n', ""),
    "config: \\r\\n no se quita": ("src/servicio/bff/configuracion.ts",
        '      if (s.endsWith("\\r\\n")) s = s.slice(0, -2);\n      else if', "      if"),
    "config: se quita todo el blanco del final": ("src/servicio/bff/configuracion.ts",
        '      if (s.endsWith("\\r\\n")) s = s.slice(0, -2);\n      else if (s.endsWith("\\n")) s = s.slice(0, -1);\n',
        "      s = s.trimEnd();\n"),
    "config: un secreto corto vale": ("src/servicio/bff/configuracion.ts",
        "      if (s.length < SECRETO_MIN || s.length > SECRETO_MAX", "      if (s.length > SECRETO_MAX"),
    "config: un secreto largo vale": ("src/servicio/bff/configuracion.ts",
        " || s.length > SECRETO_MAX || !VISIBLE.test(s))", " || !VISIBLE.test(s))"),
    "config: un secreto con espacios vale": ("src/servicio/bff/configuracion.ts", " || !VISIBLE.test(s))", ")"),
    "config: el mínimo del secreto, 16": ("src/servicio/bff/configuracion.ts",
        "export const SECRETO_MIN = 32;", "export const SECRETO_MIN = 16;"),
    "config: el fichero del secreto se lee entero": ("src/servicio/bff/configuracion.ts",
        "      b = leer(rutaSecreto, SECRETO_MAX + 2);\n",
        "      b = leer(rutaSecreto, Number.MAX_SAFE_INTEGER);\n"),
    "config: leerConTope, sin el byte de más (no ve que pasa del tope)": ("src/servicio/bff/configuracion.ts",
        "    const b = Buffer.alloc(max + 1);\n", "    const b = Buffer.alloc(max);\n"),
    "config: la CA, una ruta relativa": ("src/servicio/bff/configuracion.ts",
        '    if (ca === "" || !isAbsolute(ca))\n', '    if (ca === "")\n'),
    "config: la CA sin mirar el PEM": ("src/servicio/bff/configuracion.ts",
        '        if (b.length > CA_MAX || !b.toString("latin1").includes(PEM))\n',
        "        if (b.length > CA_MAX)\n"),
    "config: la CA sin tope": ("src/servicio/bff/configuracion.ts",
        '        if (b.length > CA_MAX || !b.toString("latin1").includes(PEM))\n',
        '        if (!b.toString("latin1").includes(PEM))\n'),
    "config: arranca sin poder leer la CA": ("src/servicio/bff/configuracion.ts",
        "        problemas.push(`${CA_EXTRA}: no se puede leer el fichero${codigo(e)}`);\n",
        "        void e;\n"),
    "config: el editor, desde cualquier origen": ("src/servicio/bff/configuracion.ts",
        "{ editor: { origenes: [origen], construccion, ", "{ editor: { origenes: [], construccion, "),
    "config: un mensaje repite el valor": ("src/servicio/bff/configuracion.ts",
        "(https://nombre: en minúsculas, sin ruta ni barra ni punto final)`,",
        "(https://nombre: en minúsculas, sin ruta ni barra ni punto final): ${origen}`,"),
    "config: la línea del arranque lleva el secreto": ("src/servicio/bff/configuracion.ts",
        '`editor ${o.editor === undefined ? "no" : "sí"}; `',
        '`editor ${o.editor === undefined ? "no" : "sí"} ${o.sesiones.oidc.secreto}; `'),
    # Parar (crearServidor().cerrar, SIGTERM en principal.ts). Mata pruebas/unidad/bff-cierre.test.ts.
    "servidor: cerrar no corta los WebSocket": ("src/servicio/bff/servidor.ts",
        "    servidor.closeIdleConnections();\n    ws?.cerrarTodo();\n",
        "    servidor.closeIdleConnections();\n"),
    "servidor: cerrar sigue aceptando": ("src/servicio/bff/servidor.ts",
        "    servidor.close();\n    servidor.closeIdleConnections();\n",
        "    servidor.closeIdleConnections();\n"),
    # Segunda ronda (la revisión): exactitud, enlaces de servicio por su valor, y parar.
    "config: un origen con punto final": ("src/servicio/bff/configuracion.ts",
        "u.origin === v && !conPuntoFinal(u);\n", "u.origin === v;\n"),
    "config: el emisor o la audiencia, con punto final": ("src/servicio/bff/configuracion.ts", "    !conPuntoFinal(u) &&\n", ""),
    "config: el emisor o la audiencia, sin ser exactos": ("src/servicio/bff/configuracion.ts",
        "    (u.href === v || u.href === `${v}/`) &&\n", ""),
    "config: sin ruta, sin la barra no vale": ("src/servicio/bff/configuracion.ts",
        "    (u.href === v || u.href === `${v}/`) &&\n", "    u.href === v &&\n"),
    "k8s: SERVICE_HOST, cualquier valor": ("src/servicio/bff/configuracion.ts",
        '  if (k === "MAE_WEB_SERVICE_HOST") return isIP(v) !== 0;\n',
        '  if (k === "MAE_WEB_SERVICE_HOST") return true;\n'),
    "k8s: SERVICE_PORT, cualquier valor": ("src/servicio/bff/configuracion.ts",
        "test(k)) return /^[1-9][0-9]{0,4}$/.test(v);\n", "test(k)) return true;\n"),
    "k8s: PORT, cualquier valor": ("src/servicio/bff/configuracion.ts",
        '    return m !== null && direccion(v, m[1] ?? "", m[2] ?? "");\n', "    return true;\n"),
    "k8s: la dirección, con cualquier nombre": ("src/servicio/bff/configuracion.ts",
        '    return m?.[1] === proto && ip(m[2] ?? "") && m[3] === puerto;\n',
        "    return m?.[1] === proto && m[3] === puerto;\n"),
    "k8s: la dirección, con cualquier puerto": ("src/servicio/bff/configuracion.ts",
        '    return m?.[1] === proto && ip(m[2] ?? "") && m[3] === puerto;\n',
        '    return m?.[1] === proto && ip(m[2] ?? "");\n'),
    "k8s: la dirección, con cualquier protocolo": ("src/servicio/bff/configuracion.ts",
        '    return m?.[1] === proto && ip(m[2] ?? "") && m[3] === puerto;\n',
        '    return m !== null && ip(m[2] ?? "") && m[3] === puerto;\n'),
    "k8s: _PROTO, cualquier valor": ("src/servicio/bff/configuracion.ts",
        '  if (m[3] === "PROTO") return v === p;\n', '  if (m[3] === "PROTO") return true;\n'),
    "k8s: _PORT, cualquier valor": ("src/servicio/bff/configuracion.ts",
        '  if (m[3] === "PORT") return v === puerto;\n', '  if (m[3] === "PORT") return true;\n'),
    "k8s: _ADDR, cualquier valor": ("src/servicio/bff/configuracion.ts",
        "  return isIP(v) !== 0;\n}\n", "  return true;\n}\n"),
    "ws: una subida después de cerrarTodo": ("src/servicio/bff/ws.ts",
        "    if (cerrando) {\n      negarla(503);\n      return;\n    }\n    const origen = req.headers.origin;\n",
        "    const origen = req.headers.origin;\n"),
    "ws: cerrarTodo no corta las subidas que esperan al demonio": ("src/servicio/bff/ws.ts",
        '      for (const a of [...aMedias]) a.destroy(new Error("el servidor para"));\n', ""),
    "ws: una subida cortada al parar, 502 (como un fallo del demonio)": ("src/servicio/bff/ws.ts",
        "      if (cerrando) {\n        negarla(503);\n        return;\n      }\n", ""),
    "servidor: al parar, una respuesta a medias deja su conexión abierta": ("src/servicio/bff/servidor.ts",
        '    for (const r of enCurso) if (!r.headersSent) r.setHeader("Connection", "close");\n', ""),
    "parada: dos señales, dos cierres": ("src/servicio/bff/parada.ts",
        "    if (parando) return;\n", ""),
    "parada: sin gracia": ("src/servicio/bff/parada.ts",
        "      servidor.closeAllConnections();\n", "      void servidor;\n"),
    "parada: sin plazo": ("src/servicio/bff/parada.ts",
        "      o.salir(1);\n", "      void o;\n"),
    "parada: al acabar el plazo, sale con 0": ("src/servicio/bff/parada.ts",
        "      o.salir(1);\n", "      o.salir(0);\n"),
    "principal: la configuración mala, con 0": ("src/servicio/bff/principal.ts",
        "    console.error(`servidor: ${e.message}`);\n    process.exit(2);\n",
        "    console.error(`servidor: ${e.message}`);\n    process.exit(0);\n"),
    "principal: el puerto ocupado, sin salir con 1": ("src/servicio/bff/principal.ts",
        "    process.exit(1);\n  });\n", "  });\n"),
    "principal: SIGTERM, sin parada": ("src/servicio/bff/principal.ts",
        '  process.on("SIGTERM", () => {\n    parar("SIGTERM");\n  });\n', ""),
    # La revisión de documentos a través del servidor (pasarela-revisiones.ts; ADR-0005, enmienda del
    # 2026-11-25). Matan pruebas/unidad/bff-revisiones.test.ts.
    "revisiones: la lista de métodos, a todo kb/review.*": ("src/servicio/bff/pasarela-revisiones.ts",
        '      if (typeof metodo !== "string" || !METODOS_REVISION.has(metodo)) {',
        '      if (typeof metodo !== "string" || !metodo.startsWith("kb/review.")) {'),
    "revisiones: sin tope de cuerpo": ("src/servicio/bff/pasarela-revisiones.ts",
        "export const MAX_REVISION = 64 * 1024;", "export const MAX_REVISION = Infinity;"),
    "revisiones: sin tope de PDF": ("src/servicio/bff/pasarela-revisiones.ts",
        "export const MAX_PDF = 10 * 1024 * 1024;", "export const MAX_PDF = Infinity;"),
    "revisiones: el PDF a trozos, sin contar": ("src/servicio/bff/pasarela-revisiones.ts",
        "        if (llevados > MAX_PDF) {", "        if (false) {"),
    "revisiones: sin Content-Digest, sigue": ("src/servicio/bff/pasarela-revisiones.ts",
        "    if (digest === null) {", "    if (false) {"),
    "revisiones: la subida, de cualquier tipo": ("src/servicio/bff/pasarela-revisiones.ts",
        "/^application\\/pdf\\s*(?:;|$)/i", "/(?:)/"),
    "revisiones: el motivo, al registro": ("src/servicio/bff/pasarela-revisiones.ts",
        "        vista.objeto = objetoActo;",
        '        vista.objeto = typeof params["reason"] === "string" ? params["reason"] : objetoActo;'),
    "revisiones: un objeto sin forma de identificador, pasa": ("src/servicio/bff/pasarela-revisiones.ts",
        "    return identificador(params[campo]) ?? undefined;", "    return identificador(params[campo]);"),
    "revisiones: mfa_required, tragado": ("src/servicio/bff/pasarela-revisiones.ts",
        "        responderJson(res, estado, respuesta);",
        '        if (tipoDe(respuesta) === "mfa_required") {\n          responderJson(res, 502);\n          return;\n        }\n'
        "        responderJson(res, estado, respuesta);"),
    "revisiones: mfa_required, en el registro como error": ("src/servicio/bff/pasarela-revisiones.ts",
        '  "mfa_required",\n', ""),
    "revisiones: sin la guarda del editor": ("src/servicio/bff/pasarela-revisiones.ts",
        "    if (origen === undefined || !desdeElEditor(req, origenes)) {", "    if (origen === undefined) {"),
    "revisiones: sin tope de peticiones": ("src/servicio/bff/pasarela-revisiones.ts",
        "    if (!cubos.de(sesion.quien.sub).tomar()) {\n      responderJson(res, 429);\n      return null;",
        "    if (false) {\n      responderJson(res, 429);\n      return null;"),
    # La vista previa de un enlace (src/editor/vista-enlace.ts): la espera, qué enlace es de una página,
    # el texto plano y las lecturas. Mata vista-enlace.test.ts.
    "vista de enlace: salir no cancela la espera": ("src/editor/vista-enlace.ts",
        "      this.clock.quitar(this.waiting.timer);\n", ""),
    "vista de enlace: cualquier ruta es una página": ("src/editor/vista-enlace.ts",
        "/^\\/([^/?#]+)(?:#.*)?$/s", "/^\\/([^?#]+)(?:#.*)?$/s"),
    "vista de enlace: los cajones, como texto": ("src/editor/vista-enlace.ts",
        "    if (inDrawer) {", "    if (inDrawer && false) {"),
    "vista de enlace: un cuerpo cifrado, como texto": ("src/editor/vista-enlace.ts",
        ' || a["encryption"] === "e2e"', ""),
    "vista de enlace: una lectura fallida, guardada": ("src/editor/vista-enlace.ts", "      cache.delete(id);\n", ""),
}

# Sin caché de módulos en disco (ver arriba): va detrás del subcomando de Vitest.
SIN_CACHE = "--fsModuleCache=false"

# La foto de la copia de trabajo de la que salen las copias (la hace `instantanea`), y su huella:
# la de los ficheros fotografiados, sin los registros de asesinos (ver `huella_de`).
FOTO = None
HUELLA = None

# Las pruebas que pasan en cada suite sin mutar (la línea base, `Bases`): una copia mutada que pasa
# con menos no probó lo mismo.
LINEA_BASE = {}

# Los resultados de cada mutante, con su veredicto, van a .cache/mutantes/: el registro de asesinos
# (asesinos-*.json, quién mató a cada uno) y los resultados, uno por línea. Es estado del corredor y
# no va en el repositorio (la regla de las pruebas, 2026-11-20): una copia de trabajo nueva empieza
# sin él y la primera pasada lo escribe.

# Los veredictos. Solo MUERTO cuenta como cazado: alguna prueba falló por una aserción. Los demás,
# salvo VIVO, son un problema del mutante o de la pasada, no de las pruebas, y se dicen aparte.
MUERTO, VIVO, NO_VIABLE, SIN_RESULTADO, ERROR, FRAGMENTO = (
    "MUERTO", "VIVO", "NO VIABLE", "SIN RESULTADO", "ERROR", "FRAGMENTO")
# Los que no cambian si se repite con el mismo árbol (--continuar se los salta).
FINALES = (MUERTO, VIVO, NO_VIABLE, FRAGMENTO)
# Un fallo de las suites que dice que el mutante no carga o no compila (lo pone `veredicto_vitest`).
PREFIJO_NO_VIABLE = "no viable: "


def ficheros():
    salida = subprocess.run(
        ["git", "-C", RAIZ, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        check=True, capture_output=True).stdout
    rutas = [r.decode() for r in salida.split(b"\0") if r]
    return [r for r in rutas if os.path.lexists(os.path.join(RAIZ, r))]


_PUERTOS = set()
_CERROJO_PUERTOS = threading.Lock()


def puerto_libre():
    """Un puerto libre, y nunca el mismo dos veces en una ejecución: con varios mutantes a la vez,
    dos copias no pueden recibir el mismo."""
    with _CERROJO_PUERTOS:
        while True:
            with socket.socket() as s:
                s.bind(("127.0.0.1", 0))
                p = s.getsockname()[1]
            if p not in _PUERTOS:
                _PUERTOS.add(p)
                return p


def huella_de(raiz, rutas):
    """SHA-256 de los ficheros `rutas` de `raiz` (ruta y contenido; un enlace, su destino). Los
    registros de asesinos no entran: están en .cache/, que `ficheros` no lista. --continuar solo se
    salta lo que se decidió con la misma huella."""
    h = hashlib.sha256()
    for rel in sorted(rutas):
        ruta = os.path.join(raiz, rel)
        h.update(rel.encode() + b"\0")
        if os.path.islink(ruta):
            h.update(b"->" + os.readlink(ruta).encode())
        else:
            with open(ruta, "rb") as fh:
                h.update(hashlib.sha256(fh.read()).digest())
    return h.hexdigest()


def instantanea():
    """Fotografía la copia de trabajo una vez: cada mutante sale de aquí, no de la copia viva."""
    global FOTO, HUELLA
    d = tempfile.mkdtemp(prefix="foto-", dir=os.environ.get("TMPDIR"))
    FOTO = d  # antes de copiar: si algo falla a medias, quitar_instantanea la borra igual
    rutas = ficheros()
    for rel in rutas:
        destino = os.path.join(d, rel)
        os.makedirs(os.path.dirname(destino), exist_ok=True)
        shutil.copy2(os.path.join(RAIZ, rel), destino, follow_symlinks=False)
    HUELLA = huella_de(d, rutas)
    # Para lo que corre desde la propia foto (la siembra del demonio, en pruebas/mutar_demonio.py).
    os.symlink(os.path.join(RAIZ, "node_modules"), os.path.join(d, "node_modules"))
    return d


def quitar_instantanea():
    global FOTO
    if FOTO:
        shutil.rmtree(FOTO, ignore_errors=True)
    FOTO = None


def copia():
    if FOTO is None:
        raise RuntimeError("sin foto de la copia de trabajo: llama antes a instantanea()")
    d = tempfile.mkdtemp(prefix="mutante-", dir=os.environ.get("TMPDIR"))
    try:
        shutil.copytree(FOTO, d, symlinks=True, dirs_exist_ok=True,
                        ignore=lambda donde, _: ["node_modules"] if donde == FOTO else [])
        os.symlink(os.path.join(RAIZ, "node_modules"), os.path.join(d, "node_modules"))
    except BaseException:
        shutil.rmtree(d, ignore_errors=True)  # una copia a medias no se queda en TMPDIR
        raise
    return d


def nucleos():
    """Los núcleos que puede usar este proceso: con Python 3.13 o más, los de su afinidad
    (os.process_cpu_count); si no, los de la máquina. Y no más de SLURM_CPUS_PER_TASK, si está: la
    misma regla que desarrollo/recursos.ts (lo menor de los dos; un trabajo de 4 núcleos puede tener
    3 en su afinidad)."""
    contar = getattr(os, "process_cpu_count", None) or os.cpu_count
    n = contar() or 1
    slurm = os.environ.get("SLURM_CPUS_PER_TASK", "")
    if slurm.isdecimal() and int(slurm) > 0:
        n = min(n, int(slurm))
    return n


def hilos_por_mutante(trabajos):
    """Cuántos procesos de prueba (Vitest, --maxWorkers) y navegadores a la vez (Playwright,
    --workers) usa cada mutante: los núcleos repartidos entre los `trabajos` que corren a la vez, al
    menos uno. Sin tope, cada suite toma casi todos los núcleos ella sola (Vitest, núcleos − 1
    procesos; Playwright, varios navegadores), y con 8 mutantes a la vez serían más de cien: con la
    máquina así, una prueba con plazos cae por la carga y un VIVO sale MUERTO."""
    return max(1, nucleos() // trabajos)


def fijar_base(suite, pasaron):
    """Apunta las pruebas que pasan en `suite` sin mutar (solo la línea base, `Bases`)."""
    LINEA_BASE[suite] = set(pasaron)


def menos_pruebas(suite, pasaron):
    """Si en la suite `suite` dejó de pasar alguna prueba que sin mutar pasaba, lo que se dice; si no,
    None. `pasaron`: los identificadores de las pruebas que pasaron. Se comparan las pruebas, no su
    número (una que desaparece y otra que aparece dejan el número igual), y las que pasan, no las que
    hay (una saltada tampoco probó nada). Sin línea base de la suite no se puede decidir: un mutante
    nunca la pone (un VIVO con pruebas de menos la dejaría baja)."""
    if suite not in LINEA_BASE:
        raise RuntimeError(f"sin línea base de {suite}: corre antes la copia sin mutar (Bases)")
    faltan = sorted(LINEA_BASE[suite] - set(pasaron))
    if not faltan:
        return None
    return f"{suite} (no pasaron {len(faltan)} de las de sin mutar, p. ej. {faltan[0]})"


def pasaron_vitest(v, d):
    """Las pruebas que pasaron en un informe JSON de Vitest: «fichero › prueba completa»."""
    return {f"{os.path.relpath(tf.get('name', ''), d)} › {a.get('fullName', a.get('title', ''))}"
            for tf in (v or {}).get("testResults", [])
            for a in tf.get("assertionResults", []) if a.get("status") == "passed"}


def pasaron_playwright(p):
    """Las pruebas que pasaron en un informe JSON de Playwright: «fichero › prueba [navegador]»."""
    fuera = set()

    def recorrer(s, ruta):
        for spec in s.get("specs", []):
            for t in spec.get("tests", []):
                if t.get("status") == "expected":
                    fuera.add(f"{spec.get('file', '')} › {' › '.join(ruta + [spec.get('title', '')])}"
                              f" [{t.get('projectName', '')}]")
        for sub in s.get("suites", []):
            recorrer(sub, ruta + [sub.get("title", "")])

    for s in (p or {}).get("suites", []):
        recorrer(s, [])
    return fuera


def cache_vite(d):
    """La caché de Vite de la copia `d`, suya: node_modules es el de la copia de trabajo (enlazado),
    y en node_modules/.vite, la de todas las copias a la vez, cada una con otra raíz, se pisarían
    (vite.config.ts lee MAE_WEB_VITE_CACHE)."""
    return {"MAE_WEB_VITE_CACHE": os.path.join(d, ".cache", "vite")}


def vitest_hilos(hilos):
    return f"--maxWorkers={hilos}"


def playwright_hilos(hilos):
    return f"--workers={hilos}"


def patron(texto, exacto=True):
    """`texto` como expresión regular de JavaScript que solo casa con él (-t de Vitest, -g de
    Playwright, sin la bandera u): se escapan solo los caracteres especiales."""
    escapado = "".join("\\" + c if c in "\\^$.*+?()[]{}|/" else c for c in texto)
    return f"^{escapado}$" if exacto else escapado


def suite_de(fichero):
    """La suite de un fichero de prueba (relativo a la raíz), o None."""
    for prefijo, suite in (("pruebas/unidad/", "unidad"), ("pruebas/entorno/", "entorno"),
                           ("pruebas/navegador/", "navegador")):
        if fichero.startswith(prefijo):
            return suite
    return None


class Veredicto:
    """Lo que dio una ejecución de una suite (o de una parte): `tipo` es «cae» (alguna prueba falló
    por una aserción: `detalle` dice cuáles), «pasa» (`pasaron`: las que pasaron), «vacia» (no corrió
    ninguna: un filtro que ya no casa), «no viable» (un fichero de pruebas no cargó: no compila o no
    se puede importar), «no corre» (sin informe, o falló algo que no es una prueba) o «colgada»."""

    def __init__(self, tipo, detalle="", pasaron=()):
        self.tipo, self.detalle, self.pasaron = tipo, detalle, set(pasaron)

    def __repr__(self):
        return f"Veredicto({self.tipo!r}, {self.detalle!r})"


def veredicto_vitest(v, d, suite):
    """El Veredicto de un informe JSON de Vitest (None si no hubo informe) de la copia `d`."""
    if v is None:
        return Veredicto("no corre", suite)
    if v.get("numFailedTests", 0) > 0:
        return Veredicto("cae", caida(suite, fallidas_vitest(v)))
    # Un fichero que falla sin ninguna prueba dentro no llegó a cargarse: no compila o no se puede
    # importar (con la copia sin mutar sí cargaba).
    sin_cargar = [tf for tf in v.get("testResults", [])
                  if tf.get("status") == "failed" and not tf.get("assertionResults")]
    if sin_cargar:
        tf = sin_cargar[0]
        return Veredicto("no viable", f"{os.path.relpath(tf.get('name', ''), d)}: "
                         f"{primeras_lineas(tf.get('message', ''), 1)}")
    if not v.get("success", False):
        return Veredicto("no corre", suite)  # falló algo que no es una prueba
    pasaron = pasaron_vitest(v, d)
    if not pasaron:
        return Veredicto("vacia", suite)
    return Veredicto("pasa", pasaron=pasaron)


def veredicto_playwright(p):
    """El Veredicto de un informe JSON de Playwright (None si no hubo informe)."""
    estad = (p or {}).get("stats", {})
    # Una prueba que se pasa de tiempo también cuenta como caída ("unexpected"): por eso se dice qué
    # prueba cayó; si no es la del mecanismo mutado, es una prueba inestable. Va antes que "errors":
    # al parar en el primer fallo, Playwright puede dejar ahí el aviso de que paró.
    if estad.get("unexpected", 0) > 0:
        return Veredicto("cae", caida("navegador", fallidas_playwright(p)))
    if p is None or p.get("errors"):
        return Veredicto("no corre", "navegador")  # p. ej., el servidor web no arrancó
    pasaron = pasaron_playwright(p)
    if estad.get("expected", 0) == 0 or not pasaron:
        return Veredicto("vacia", "navegador")
    return Veredicto("pasa", pasaron=pasaron)


def vitest(d, suite, entorno, hilos, *, ficheros=(), prueba=None, envolver=None, fase=None,
           informe=None, registro=None):
    """Corre Vitest en la copia `d` (todo, o `ficheros`, y de ellos solo `prueba`, su nombre
    completo) y da su Veredicto. Para en el primer fallo. `envolver`: lo que va delante de la orden
    (el demonio de usar y tirar)."""
    salida = os.path.join(d, informe or f"vitest-{fase or suite}.json".replace(":", "-"))
    orden = ["npx", "vitest", "run", *ficheros, "--bail=1", SIN_CACHE, vitest_hilos(hilos),
             "--reporter=json", "--reporter=verbose", f"--outputFile.json={salida}"]
    if prueba:
        orden[3 + len(ficheros):3 + len(ficheros)] = ["-t", patron(prueba)]
    if envolver:
        orden = envolver(orden)
    if not ejecutar(orden, d, entorno, 300, registro, fase=fase or suite):
        return Veredicto("colgada", suite)
    return veredicto_vitest(leer_json(salida), d, suite)


def playwright(d, entorno, hilos, *, fichero=None, prueba=None, proyecto=None, envolver=None,
               fase=None, registro=None):
    """Corre Playwright en la copia `d` (todo, o el fichero `fichero` y en él la prueba `prueba` del
    navegador `proyecto`) y da su Veredicto. Para en el primer fallo."""
    salida = os.path.join(d, f"playwright-{fase or 'navegador'}.json".replace(":", "-"))
    orden = ["npx", "playwright", "test"]
    if fichero:
        orden.append(fichero)  # Playwright lo busca en la ruta de cada fichero
    if prueba:
        orden += ["-g", patron(prueba, exacto=False)]
    if proyecto:
        orden.append(f"--project={proyecto}")
    orden += ["--max-failures=1", playwright_hilos(hilos), "--reporter=json,list"]
    if envolver:
        orden = envolver(orden)
    if not ejecutar(orden, d, dict(entorno, PLAYWRIGHT_JSON_OUTPUT_NAME=salida), 600, registro,
                    fase=fase or "navegador"):
        return Veredicto("colgada", "navegador")
    return veredicto_playwright(leer_json(salida))


# La línea base: cada suite, sin mutar, una vez por pasada y solo si algún mutante la necesita.
BASES = None


class SinBase(Exception):
    """La copia sin mutar no pasa una suite: no se puede mutar (ningún resultado valdría)."""


class Bases:
    """La línea base de la pasada, suite a suite, cuando un mutante la necesita por primera vez: la
    copia sin mutar (de `copia_fn`) corre la suite entera con `correr_suite(d, suite)` -> Veredicto.
    Tiene que pasar entera; si no, SinBase (y la pasada se para). Los demás que la necesitan esperan
    a que acabe; los que no, siguen. Corre al empezar, casi sin carga: una prueba que cae por la
    carga la ve la confirmación de cada MUERTO (`confirmar`), no esta."""

    def __init__(self, copia_fn, correr_suite, al_fallar=None):
        self.copia_fn, self.correr_suite, self.al_fallar = copia_fn, correr_suite, al_fallar
        self.cerrojos, self.hechas, self.tiempos = {}, {}, {}
        self.cerrojo = threading.Lock()

    def asegurar(self, suite):
        with self.cerrojo:
            cerrojo = self.cerrojos.setdefault(suite, threading.Lock())
        with cerrojo:
            if suite in self.hechas:
                if self.hechas[suite] is not True:
                    raise SinBase(self.hechas[suite])
                return
            inicio = time.monotonic()
            d = self.copia_fn()
            try:
                v = self.correr_suite(d, suite)
                if v.tipo != "pasa":
                    motivo = (f"la copia sin mutar no pasa {suite} ({v.tipo}: {v.detalle}): no se"
                              " puede mutar")
                    if self.al_fallar:
                        motivo += self.al_fallar(d, f"sin-mutar-{suite}")
                    self.hechas[suite] = motivo
                    raise SinBase(motivo)
                fijar_base(suite, v.pasaron)
                self.hechas[suite] = True
            finally:
                self.tiempos[suite] = time.monotonic() - inicio
                shutil.rmtree(d, ignore_errors=True)


def asegurar_base(suite):
    if BASES is None:
        raise RuntimeError("sin Bases: mutar() la pone antes de correr ningún mutante")
    BASES.asegurar(suite)


def avisar(texto):
    """Un aviso de este mutante: va con su resultado y lo imprime el hilo principal."""
    avisos = getattr(_MEDIDA, "avisos", None)
    if avisos is not None:
        avisos.append(texto)


def filtro_de(asesino):
    """(suite, filtro de `correr_suite`) para correr sola la prueba `asesino` ({suite, fichero,
    prueba[, proyecto]}); la suite es None si el fichero no es de ninguna."""
    suite = asesino.get("suite") or suite_de(asesino.get("fichero", ""))
    if suite == "navegador":
        return suite, {"fichero": asesino["fichero"], "prueba": asesino.get("prueba"),
                       "proyecto": asesino.get("proyecto")}
    return suite, {"ficheros": [asesino["fichero"]], "prueba": asesino.get("prueba")}


def asesino_primero(d, asesino, correr_suite):
    """La prueba que mató al mutante la última vez (el registro, `asesino`), sola, con la línea base
    de su suite: [caída] si cae; si no, [] (sin decidir nada: siguen las demás, también si la prueba
    ya no está o no casa, y eso se avisa). `correr_suite(d, suite, **filtro)` -> Veredicto."""
    suite, filtro = filtro_de(asesino)
    if suite is None:
        avisar(f"aviso: el registro nombra {asesino.get('fichero')!r}, que no es de ninguna suite:"
               " se corren las suites")
        return []
    asegurar_base(suite)
    v = correr_suite(d, suite, fase="asesino", **filtro)
    if v.tipo == "cae":
        return [v.detalle]
    if v.tipo == "vacia":
        avisar(f"aviso: la prueba del registro ({asesino['fichero']} › {asesino.get('prueba')})"
               " ya no está: se corren las suites")
    elif v.tipo != "pasa":
        avisar(f"aviso: la prueba del registro ({asesino['fichero']} › {asesino.get('prueba')})"
               f" no llegó a decir nada ({v.tipo}: {v.detalle}): se corren las suites")
    return []


# Las suites cuya prueba del registro se confirma a la vez que corre el mutante (ver
# `ejecutar_mutantes`): las de navegador y las del entorno, que esperan. Medido:
# una prueba de navegador del entorno que cae lo hace al acabar el plazo de su aserción (30 s), con
# poca carga; la misma sin mutar tarda 12 s, y en la pasada entera de demonio (616) las 61 que mató
# una de navegador se llevaban 4986 s de 8470. Las unitarias no: tardan 1 o 2 s, y adelantarlas no
# ganó nada que se vea (40 mutantes de demonio con 4 núcleos: mediana de 2,7 a 2,4 s, media de 4,3 a 4,4).
SUITES_ADELANTADAS = ("navegador", "entorno")


def misma_prueba(a, b):
    """Si los asesinos `a` y `b` ({suite, fichero, prueba[, proyecto]}) son la misma prueba."""
    if not a or not b:
        return False
    clave = lambda q: (q.get("suite") or suite_de(q.get("fichero", "")), q.get("fichero"),  # noqa: E731
                       q.get("prueba"), q.get("proyecto"))
    return clave(a) == clave(b)


def confirmar(d, asesino, correr_suite):
    """La prueba que acaba de matar a un mutante (`asesino`), sola y sin mutar, en la copia sin mutar
    `d`: su Veredicto. Tiene que pasar; si no, la muerte puede ser de la carga (ver
    `ejecutar_mutantes`). `correr_suite(d, suite, **filtro)` -> Veredicto."""
    suite, filtro = filtro_de(asesino)
    if suite is None:
        return Veredicto("no corre", f"{asesino.get('fichero')!r} no es de ninguna suite")
    return correr_suite(d, suite, fase="confirmar", **filtro)


def relacionadas(d, fichero, entorno, hilos):
    """Las pruebas unitarias que importan `fichero`, en la copia `d`: [caída] si alguna cae, [] si no
    (o si ninguna lo importa). Un fallo de la propia ejecución no decide nada: siguen las suites."""
    asegurar_base("unidad")
    salida = os.path.join(d, "vitest-relacionadas.json")
    if not ejecutar(["npx", "vitest", "related", fichero, "--run", "--bail=1", SIN_CACHE,
                     vitest_hilos(hilos), "--reporter=json", f"--outputFile={salida}"], d, entorno,
                    300, fase="relacionadas"):
        return []
    v = leer_json(salida)
    if v and v.get("numFailedTests", 0) > 0:
        return [caida("unidad", fallidas_vitest(v))]
    return []


def suites_enteras(d, suites, correr_suite):
    """(caídas, errores): cada suite de `suites`, entera y en orden, con su línea base, hasta la
    primera que mata al mutante o no corre. Un mutante solo sale sin caídas ni errores (VIVO) si
    todas pasan con todas las pruebas de sin mutar."""
    for suite in suites:
        asegurar_base(suite)
        v = correr_suite(d, suite)
        if v.tipo == "cae":
            return [v.detalle], []
        if v.tipo == "colgada":
            return [], [f"{suite} (colgada)"]
        if v.tipo == "no viable":
            return [], [f"{PREFIJO_NO_VIABLE}{suite} ({v.detalle})"]
        if v.tipo != "pasa":
            return [], [suite]
        if (menos := menos_pruebas(suite, v.pasaron)):
            return [], [menos]
    return [], []


def ficheros_que_caen(d):
    """Las pruebas que cayeron en la copia `d` (de sus informes JSON), cada una como asesino para el
    registro: {suite, fichero (relativo a la raíz), prueba, proyecto (Playwright)} y su mensaje."""
    fuera = []
    for nombre in sorted(os.listdir(d)):
        if nombre.startswith("vitest") and nombre.endswith(".json"):
            for tf in (leer_json(os.path.join(d, nombre)) or {}).get("testResults", []):
                rel = os.path.relpath(tf.get("name", ""), d)
                for a in tf.get("assertionResults", []):
                    if a.get("status") == "failed":
                        fuera.append(({"suite": suite_de(rel) or "unidad", "fichero": rel,
                                       "prueba": " > ".join([*a.get("ancestorTitles", []),
                                                             a.get("title", "")])},
                                      "\n".join(a.get("failureMessages") or [])))
        elif nombre.startswith("playwright") and nombre.endswith(".json"):
            p = leer_json(os.path.join(d, nombre)) or {}
            raiz_pruebas = (p.get("config") or {}).get("rootDir")
            dir_rel = (os.path.relpath(raiz_pruebas, d) if raiz_pruebas
                       else os.path.join("pruebas", "navegador"))

            def recorrer(s):
                for spec in s.get("specs", []):
                    for t in spec.get("tests", []):
                        if t.get("status") == "unexpected":
                            error = next((r.get("error") for r in t.get("results", [])
                                          if r.get("error")), None) or {}
                            fuera.append(({"suite": "navegador",
                                           "fichero": os.path.normpath(
                                               os.path.join(dir_rel, spec.get("file", ""))),
                                           "prueba": spec.get("title", ""),
                                           "proyecto": t.get("projectName", "")},
                                          error.get("message", "")))
                for sub in s.get("suites", []):
                    recorrer(sub)
            for s in p.get("suites", []):
                recorrer(s)
    return fuera


def primeras_lineas(texto, n=5):
    """Las `n` primeras líneas no vacías de `texto`, sin los códigos de color de la terminal."""
    limpio = re.sub(r"\x1b\[[0-9;]*m", "", texto or "")
    return "\n".join([l for l in limpio.splitlines() if l.strip()][:n])


# Lo que, si cambia, puede cambiar el resultado de cualquier mutante: con --desde, todos. Cada
# entrada existe (lo comprueba pruebas/test_mutar.py). Además, cualquier fichero de pruebas/ que no
# sea una prueba (=*.test.ts=, =*.spec.ts=): ayudantes y datos, que no se apuntan como asesinos.
GLOBALES = ("package.json", "package-lock.json", "vite.config.ts", "playwright.config.ts",
            "tsconfig.json", "pruebas/mutar_", "scripts/entorno.sh", "desarrollo/", "vendor/")


def es_global(ruta):
    if ruta.startswith(GLOBALES):
        return True
    return ruta.startswith("pruebas/") and not ruta.endswith((".test.ts", ".spec.ts"))


def cambiados_desde(ref):
    """Los ficheros que cambiaron desde `ref`: los commits (ref...HEAD), lo que no está en un commit y
    lo nuevo."""
    salida = set()
    # --no-renames: un fichero renombrado sale con su nombre viejo y el nuevo (el viejo puede ser el
    # que mató a un mutante).
    for orden in (["git", "diff", "--no-renames", "--name-only", f"{ref}...HEAD"],
                  ["git", "diff", "--no-renames", "--name-only", "HEAD"],
                  ["git", "ls-files", "--others", "--exclude-standard"]):
        r = subprocess.run(["git", "-C", RAIZ, *orden[1:]], check=True, capture_output=True,
                           text=True)
        salida.update(l for l in r.stdout.splitlines() if l)
    return salida


class Uso(Exception):
    """Argumentos que no valen: se dice por qué y se sale con 2."""


def leer_argumentos(argv, mutantes):
    """(nombres pedidos o todos, REF de --desde o None, modo para la última línea, trabajos).
    --continuar lo quita antes `quitar_continuar`."""
    argv = list(argv)
    ref = None
    trabajos = os.environ.get("MAE_WEB_MUTANTES_TRABAJOS", "8")
    if argv.count("--trabajos") > 1:
        raise Uso("--trabajos dos veces")
    if "--trabajos" in argv:
        i = argv.index("--trabajos")
        if i + 1 >= len(argv):
            raise Uso("--trabajos necesita un número")
        trabajos = argv[i + 1]
        del argv[i:i + 2]
    # isdecimal, no isdigit: "²" es un dígito, pero int() no lo lee.
    if not trabajos.isdecimal() or int(trabajos) < 1:
        raise Uso(f"--trabajos tiene que ser un entero de 1 o más, no {trabajos!r}")
    trabajos = min(int(trabajos), nucleos())
    if "--desde" in argv:
        i = argv.index("--desde")
        if i + 1 >= len(argv) or argv[i + 1].startswith("-"):
            raise Uso("--desde necesita una referencia de git (p. ej. origin/main)")
        ref = argv[i + 1]
        del argv[i:i + 2]
    desconocidos = [n for n in argv if n not in mutantes]
    if desconocidos:
        raise Uso(f"mutantes que no existen: {desconocidos}")
    if ref is not None:
        modo = f"--desde {ref}"
    elif argv:
        modo = "nombrados"
    else:
        modo = "pasada entera"
    return argv or list(mutantes), ref, modo, trabajos


def quitar_continuar(argv):
    """(argv sin --continuar, si estaba)."""
    return [a for a in argv if a != "--continuar"], "--continuar" in argv


def asesino_vale(asesino):
    """Un asesino del registro que todavía sirve: una prueba de alguna suite, dentro del árbol y que
    existe. Uno que ya no está (renombrado o borrado) obliga a correr el mutante entero."""
    q = (asesino or {}).get("fichero") if isinstance(asesino, dict) else None
    return (bool(q) and not os.path.isabs(q) and not q.startswith("..")
            and suite_de(q) is not None and os.path.isfile(os.path.join(RAIZ, q)))


def elegir(argv, mutantes, registro):
    """Los mutantes que se corren: los nombrados, o todos; con --desde REF, solo los de lo que cambió
    desde REF: los de un fichero que cambió, los que mató alguna prueba que cambió (según `registro`,
    lo que mató cada uno la última vez), y los que no tienen un registro que sirva (ninguno, o con
    un asesino que ya no está). Si cambió algo común (`es_global`), todos. Es para ir rápido
    mientras se trabaja: antes de cada pull request, la pasada entera."""
    nombres, ref, _, _ = leer_argumentos(argv, mutantes)
    if ref is None:
        return nombres
    cambios = cambiados_desde(ref)
    if any(es_global(c) for c in cambios):
        print(f"desde {ref}: cambió algo que afecta a todos; se corren todos", flush=True)
        return nombres
    matanzas = leer_registro(registro)
    elegidos = []
    for n in nombres:
        quien = matanzas.get(n)
        if mutantes[n][0] in cambios or not asesino_vale(quien) or quien["fichero"] in cambios:
            elegidos.append(n)
    print(f"desde {ref}: {len(elegidos)} de {len(nombres)} mutantes", flush=True)
    return elegidos


def leer_registro(registro):
    """{mutante: asesino} del registro (.cache/mutantes/asesinos-*.json); lo que no es un asesino
    (un diccionario con su fichero) no cuenta."""
    datos = leer_json(registro)
    if not isinstance(datos, dict):
        return {}
    return {n: q for n, q in datos.items() if isinstance(q, dict) and q.get("fichero")}


def olvidar_matanza(registro, nombre):
    """Un mutante que no salió MUERTO pierde su registro: la siguiente pasada con --desde lo corre."""
    datos = leer_registro(registro)
    if nombre in datos:
        del datos[nombre]
        escribir_registro(registro, datos)


def escribir_registro(registro, datos):
    """El registro, un mutante por línea (en orden, para que un cambio se vea en el diff)."""
    os.makedirs(os.path.dirname(registro), exist_ok=True)
    lineas = [f"{a_json(n)}: {a_json(datos[n], sort_keys=True)}" for n in sorted(datos)]
    with open(registro + ".nuevo", "w", encoding="utf-8") as fh:
        fh.write("{\n" + ",\n".join(lineas) + ("\n" if lineas else "") + "}\n")
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(registro + ".nuevo", registro)


def apuntar_matanzas(registro, matanzas):
    """Apunta de una vez, en `registro`, qué prueba mató a cada mutante de `matanzas` (nombre:
    asesino); uno sin asesino pierde su registro."""
    datos = leer_registro(registro)
    for nombre, quien in matanzas.items():
        if quien:
            datos[nombre] = quien
        else:
            datos.pop(nombre, None)
    escribir_registro(registro, datos)


def definicion(mutante):
    """La huella de la entrada de un mutante (fichero, fragmento, sustituto)."""
    return hashlib.sha256(json.dumps(list(mutante[:3]), ensure_ascii=False).encode()).hexdigest()[:16]


def leer_resultados(ruta, lista, huella, mutantes):
    """{mutante: su última línea} de los resultados de `ruta` con veredicto final (FINALES), de esta
    `lista`, con esta `huella` del árbol y con la misma entrada: lo que --continuar se salta."""
    hechos = {}
    try:
        with open(ruta, encoding="utf-8") as fh:
            lineas = fh.readlines()
    except OSError:
        return hechos
    for linea in lineas:
        try:
            r = json.loads(linea)
        except ValueError:
            continue  # una línea a medias (se paró escribiéndola)
        n = r.get("nombre")
        if (r.get("tipo") == "mutante" and r.get("lista") == lista and r.get("huella") == huella
                and n in mutantes and r.get("definicion") == definicion(mutantes[n])):
            if r.get("resultado") in FINALES:
                hechos[n] = r
            else:
                hechos.pop(n, None)  # lo último que se sabe de él no es final
    return hechos


def a_json(valor, **k):
    """`valor` en JSON legible (sin escapar lo que no es ASCII), salvo si lleva un sustituto suelto
    (el mensaje de una prueba de sustitutos, p. ej.), que en UTF-8 no se puede escribir: entonces,
    escapado."""
    texto = json.dumps(valor, ensure_ascii=False, **k)
    try:
        texto.encode("utf-8")
    except UnicodeEncodeError:
        texto = json.dumps(valor, **k)
    return texto


def anadir_resultado(ruta, fila):
    """Añade `fila` (una línea JSON) a los resultados, en el acto."""
    if ruta is None:
        return
    os.makedirs(os.path.dirname(ruta), exist_ok=True)
    with open(ruta, "a", encoding="utf-8") as fh:
        fh.write(a_json(fila) + "\n")
        fh.flush()
        os.fsync(fh.fileno())


def resumen(filas, n=10):
    """Las líneas del resumen: los `n` mutantes más lentos y el tiempo de cada fase (las suites, la
    línea base, la copia) sumado entre todos."""
    lineas = [f"los {min(n, len(filas))} más lentos:"]
    for f in sorted(filas, key=lambda f: -f["total_s"])[:n]:
        lineas.append(f"  {f['total_s']:8.1f} s  {f['resultado']:13} {f['nombre']}")
    por_fase = {}
    for f in filas:
        for fase in f.get("fases", []):
            por_fase[fase["fase"]] = por_fase.get(fase["fase"], 0) + fase["s"]
    lineas.append("tiempo por fase: " + ", ".join(
        f"{k} {v:.0f} s" for k, v in sorted(por_fase.items(), key=lambda kv: -kv[1])))
    return lineas


# El cgroup de este proceso (cgroup v2), para ver si el núcleo mató algo por falta de memoria: con
# un tope de memoria (systemd-run, por ejemplo), un proceso de prueba matado así hace caer una prueba, y un VIVO saldría
# MUERTO. memory.events cuenta también lo de los cgroups de dentro.
PROC_CGROUP = "/proc/self/cgroup"
CGROUP_FS = "/sys/fs/cgroup"


def cgroup_propio():
    """El directorio del cgroup v2 de este proceso, o None."""
    try:
        with open(PROC_CGROUP, encoding="utf-8") as fh:
            lineas = fh.read().splitlines()
    except OSError:
        return None
    for linea in lineas:
        if linea.startswith("0::"):
            return os.path.join(CGROUP_FS, linea[3:].lstrip("/"))
    return None


def _leer_cgroup(cg, fichero):
    if cg is None:
        return None
    try:
        with open(os.path.join(cg, fichero), encoding="utf-8") as fh:
            return fh.read()
    except OSError:
        return None


def oom_kills(cg):
    """El contador oom_kill de memory.events del cgroup `cg`, o None si no se puede leer."""
    for linea in (_leer_cgroup(cg, "memory.events") or "").splitlines():
        clave, _, valor = linea.partition(" ")
        if clave == "oom_kill" and valor.strip().isdecimal():
            return int(valor)
    return None


def pico_memoria(cg):
    """memory.peak del cgroup `cg`, en bytes, o None."""
    valor = (_leer_cgroup(cg, "memory.peak") or "").strip()
    return int(valor) if valor.isdecimal() else None


# Lo que se mide de cada mutante, en el hilo que lo corre: las fases (cada orden que lanza
# `ejecutar`, con su nombre y sus segundos), si el núcleo mató algún proceso suyo con una señal, y
# sus avisos.
_MEDIDA = threading.local()


def ejecutar_mutantes(elegidos, mutantes, registro, copia_fn, correr_fn, trabajos, al_error=None,
                      resultados=None, lista=None, continuar=False, confirmar_fn=None):
    """Corre los mutantes `elegidos`, `trabajos` a la vez, cada uno en su copia (de `copia_fn`), con
    `correr_fn(d, nombre, fichero, asesino)` -> (caídas, errores[, avisos]); `asesino`: lo que lo
    mató la última vez (el registro), si aún sirve. La línea base de cada suite la pone `BASES`.

    Cada resultado se imprime al llegar y se añade a `resultados` (una línea JSON: veredicto, quién
    lo mató y su mensaje, y los segundos de cada fase); el registro se escribe aquí, en un solo hilo.
    Con `continuar`, se salta los que ya tienen veredicto final en `resultados` con la misma `lista`,
    la misma huella del árbol (HUELLA) y la misma entrada.

    Un mutante que no es VIVO y durante el que el núcleo mató algún proceso (oom_kill en el cgroup,
    o una señal a una de sus órdenes) no tiene resultado: se repite una vez; si vuelve a pasar,
    SIN RESULTADO. Un VIVO no lo puede dar un proceso matado (tiene que pasar todo lo de sin mutar).

    Con `confirmar_fn(d, asesino)` -> Veredicto, cada MUERTO se confirma en seguida, en el mismo
    hilo (los demás mutantes siguen corriendo: la misma carga): la prueba que lo mató, sola, en otra
    copia sin mutar (de `copia_fn`). Si no pasa (o no se sabe qué prueba lo mató), una prueba puede
    estar cayendo por la carga y no por el mutante: este sale SIN RESULTADO, sin repetirlo, y la
    pasada no es fiable.

    Devuelve (los que no salieron MUERTO, en el orden pedido; por qué la pasada no es fiable: los
    MUERTO que no se confirmaron, uno por línea).

    El registro: un mutante que no sale MUERTO pierde el suyo en cuanto llega (así --desde lo vuelve
    a correr aunque la pasada no acabe; olvidar nunca hace saltarse nada). Los MUERTO de esta pasada
    se escriben de una vez, al final, solo si la pasada acabó entera: si muere antes (SIGKILL,
    SIGHUP, un Ctrl-C en cualquier momento), no queda ninguno a medias. Ni si no es fiable.

    Un fallo (o Ctrl-C) para todo en seguida (`matar_grupos`) y sale de aquí cuando los hilos han
    parado: hasta entonces pueden estar copiando de la foto."""
    matanzas = leer_registro(registro)
    cg = cgroup_propio()
    oom_inicio = oom_kills(cg)
    if oom_inicio is None:
        print("aviso: no se puede comprobar si faltó memoria (sin memory.events en el cgroup de este"
              " proceso): un proceso de prueba matado por eso daría un MUERTO falso", flush=True)
    pasada = time.strftime("%Y%m%dT%H%M%S")
    hechos = (leer_resultados(resultados, lista, HUELLA, mutantes)
              if continuar and resultados else {})
    hechos = {n: r for n, r in hechos.items() if n in elegidos}
    if continuar:
        print(f"--continuar: {len(hechos)} de {len(elegidos)} ya tienen veredicto con este árbol;"
              " se saltan", flush=True)
    anadir_resultado(resultados, {"tipo": "pasada", "pasada": pasada, "lista": lista,
                                  "huella": HUELLA, "mutantes": len(elegidos),
                                  "saltados": len(hechos), "trabajos": trabajos})

    def confirmar_muerte(nombre, quien, copiar):
        """None si la prueba que mató a `nombre` (`quien`) pasa sin mutar, en una copia de
        `copiar()`; si no, por qué no vale."""
        if quien is None:
            return "no se sabe qué prueba lo mató: no se puede confirmar sin mutar"
        inicio = time.monotonic()
        dc = copiar()
        _MEDIDA.fases.append({"fase": "copia:confirmar", "s": round(time.monotonic() - inicio, 2)})
        try:
            v = confirmar_fn(dc, quien)
            if v.tipo == "pasa":
                return None
            motivo = (f"sin mutar, {quien.get('fichero')} › {quien.get('prueba')} tampoco pasa"
                      f" ({v.tipo}: {v.detalle})")
            if al_error:
                motivo += al_error(dc, f"confirmar-{nombre}")
            return motivo
        finally:
            shutil.rmtree(dc, ignore_errors=True)

    def adelantar(nombre, asesino, copiar):
        """La confirmación de `asesino` (la prueba del registro), en otro hilo y a la vez que el
        mutante: casi siempre es la que lo mata, y así su confirmación no espera a que acabe (en las
        de navegador, la prueba mutada espera el plazo de su aserción, 30 s, sin apenas carga). Antes,
        la línea base de su suite, como `asesino_primero`. Devuelve con qué esperarla:
        {"sospecha": …} o {"error": excepción}. Lo que mide (sus fases, si una orden murió por una
        señal, sus avisos) pasa al mutante al esperarla."""
        hecho = {}

        def correr_():
            _MEDIDA.fases, _MEDIDA.senal, _MEDIDA.avisos = [], False, []
            try:
                suite, _ = filtro_de(asesino)
                if BASES is not None and suite is not None:
                    asegurar_base(suite)
                hecho["sospecha"] = confirmar_muerte(nombre, asesino, copiar)
            except BaseException as e:  # noqa: B036 - se relanza en el hilo del mutante
                hecho["error"] = e
            finally:
                hecho["medida"] = (_MEDIDA.fases, _MEDIDA.senal, _MEDIDA.avisos)

        hilo = threading.Thread(target=correr_, daemon=True)
        hilo.start()

        def esperar(usada=True):
            hilo.join()
            fases, senal, avisos = hecho.pop("medida")
            sufijo = "" if usada else ":descartada"
            _MEDIDA.fases.extend(dict(f, fase=f["fase"] + sufijo) if f["fase"].endswith("confirmar")
                                 else f for f in fases)
            _MEDIDA.senal = _MEDIDA.senal or senal
            _MEDIDA.avisos.extend(avisos)
            return hecho

        return esperar

    def intento(nombre, fichero, a, b, asesino):
        """(veredicto, detalle, quien, mensaje, avisos, por qué la pasada no es fiable o None)."""
        _MEDIDA.fases, _MEDIDA.senal, _MEDIDA.avisos = [], False, []
        esperar = None
        oom_antes = oom_kills(cg)
        inicio = time.monotonic()
        d = copia_fn()
        _MEDIDA.fases.append({"fase": "copia", "s": round(time.monotonic() - inicio, 2)})
        mensaje, quien = "", None
        try:
            ruta = os.path.join(d, fichero)
            with open(ruta, encoding="utf-8") as fh:
                texto = fh.read()
            if texto.count(a) != 1:
                return FRAGMENTO, "fragmento no único o ausente", None, "", [], None
            with open(ruta, "w", encoding="utf-8") as fh:
                fh.write(texto.replace(a, b))
            if (asesino is not None and confirmar_fn is not None
                    and filtro_de(asesino)[0] in SUITES_ADELANTADAS):
                esperar = adelantar(nombre, asesino, copia_fn)
            caidas, errores, *avisos = correr_fn(d, nombre, fichero, asesino)
            avisos = list(avisos[0]) if avisos else []
            no_viable = [e for e in errores if e.startswith(PREFIJO_NO_VIABLE)]
            estado = (MUERTO if caidas else NO_VIABLE if no_viable else ERROR if errores
                      else VIVO)
            detalle = f"caen {', '.join(caidas) or 'ninguna'}"
            if errores:
                detalle += f"; no corren {', '.join(errores)}"
                mensaje = "\n".join(errores)
                if al_error:
                    detalle += al_error(d, nombre)
            if estado == MUERTO:
                caidas_ = ficheros_que_caen(d)
                if caidas_:
                    quien, mensaje = caidas_[0][0], primeras_lineas(caidas_[0][1])
            sospecha = None
            # La confirmación adelantada vale si la que lo mató es la del registro; si no (o no
            # murió), se espera igual (sin procesos sueltos) y no cuenta.
            usada = estado == MUERTO and misma_prueba(quien, asesino)
            hecho = esperar(usada) if esperar is not None else None
            esperar = None
            if hecho is not None and "error" in hecho and (usada or not isinstance(
                    hecho["error"], Parado)):
                raise hecho["error"]
            if estado == MUERTO and confirmar_fn is not None:
                sospecha = (hecho["sospecha"] if hecho is not None and usada
                            else confirmar_muerte(nombre, quien, copia_fn))
            oom_despues = oom_kills(cg)
            oom = (oom_despues - oom_antes if None not in (oom_antes, oom_despues) else 0)
            if estado != VIVO and (oom or _MEDIDA.senal):
                motivo = (f"{oom} procesos matados por falta de memoria (oom_kill)" if oom
                          else "una orden murió por una señal")
                detalle = f"{motivo} mientras corría; era {estado}: {detalle}"
                estado, sospecha = SIN_RESULTADO, None  # se repite: la causa ya se sabe
            elif sospecha:
                detalle = (f"{sospecha}: puede caer por la carga y no por el mutante; era {estado}:"
                           f" {detalle}")
                estado = SIN_RESULTADO
            return estado, detalle, quien, mensaje, avisos + _MEDIDA.avisos, sospecha
        finally:
            if esperar is not None:
                esperar(False)  # salió por una excepción: sin procesos sueltos, y la de aquí manda
            shutil.rmtree(d, ignore_errors=True)

    def uno(nombre):
        fichero, a, b = mutantes[nombre][:3]
        asesino = matanzas.get(nombre)
        if asesino is not None and not asesino_vale(asesino):
            aviso_registro = [f"aviso: {nombre}: el registro nombra {asesino.get('fichero')!r}, que"
                              " ya no está: se corren las suites"]
            asesino = None
        else:
            aviso_registro = []
        inicio = time.monotonic()
        fases, avisos = [], list(aviso_registro)
        for n in (1, 2):
            estado, detalle, quien, mensaje, avisos_, sospecha = intento(nombre, fichero, a, b,
                                                                        asesino)
            fases += [dict(f, intento=n) for f in _MEDIDA.fases]
            avisos += avisos_
            if estado != SIN_RESULTADO or sospecha:
                break
            if n == 1:
                avisos.append(f"aviso: {nombre}: sin resultado ({detalle}); se repite una vez")
        # La línea base que le tocó correr a este mutante va en sus fases, pero no en su tiempo.
        total = time.monotonic() - inicio - sum(f["s"] for f in fases
                                                if f["fase"].startswith("base:"))
        fila = {"tipo": "mutante", "pasada": pasada, "lista": lista, "huella": HUELLA,
                "nombre": nombre, "definicion": definicion(mutantes[nombre]),
                "resultado": estado, "asesino": quien, "mensaje": mensaje,
                "registro": ("caducado" if aviso_registro else "usado" if asesino else "sin"),
                "intentos": n, "fases": fases, "total_s": round(total, 2)}
        if sospecha:
            fila["no_fiable"] = sospecha
        linea = f"{estado:13} {nombre} ({total:.1f} s): {detalle}"
        return nombre, estado, linea, quien, avisos, fila, sospecha

    def tarea(fn, arg):
        # Un hilo que acaba uno coge el siguiente antes de que el principal pueda cancelar nada: por
        # eso el que falla pone _PARANDO antes de que su futuro acabe, y nada empieza si está puesto.
        # Lo parado da None, no Parado: así el principal ve el fallo que lo causó, no el de otro.
        if _PARANDO.is_set():
            return None
        try:
            return fn(arg)
        except Parado:
            return None
        except BaseException:
            _PARANDO.set()
            raise

    malos, no_fiable, muertos, filas = set(), [], {}, []
    for nombre, r in hechos.items():
        if r["resultado"] != MUERTO:
            malos.add(nombre)
    hilos = ThreadPoolExecutor(max_workers=trabajos)
    try:
        futuros = [hilos.submit(tarea, uno, nombre) for nombre in elegidos if nombre not in hechos]
        for futuro in as_completed(futuros):
            r = futuro.result()
            if r is None:
                continue  # parado: el fallo que lo paró llega por su futuro
            nombre, estado, linea, quien, avisos, fila, sospecha = r
            if sospecha:
                no_fiable.append(f"{nombre}: {sospecha}")
            for aviso in avisos:
                print(aviso, flush=True)
            print(linea, flush=True)
            anadir_resultado(resultados, fila)
            filas.append(fila)
            if estado == MUERTO:
                muertos[nombre] = quien  # se escribe al final, si la pasada acaba entera
            else:
                olvidar_matanza(registro, nombre)
                malos.add(nombre)
    except BaseException as e:
        # Primero que nada empiece ya: otro Ctrl-C en lo que sigue no puede dejar la cola andando.
        parar_cola(hilos)
        try:
            print(f"parando ({type(e).__name__}: {e}): se paran las suites en curso", flush=True)
            matar_grupos()
        except KeyboardInterrupt:
            parar_cola(hilos)
            matar_grupos(gracia=0)  # otro Ctrl-C mientras daba tiempo: SIGKILL ya
        raise
    finally:
        esperar_hilos(hilos)
        _PARANDO.clear()
        oom_fin = oom_kills(cg)
        if None not in (oom_inicio, oom_fin) and oom_fin > oom_inicio:
            print(f"memoria: {oom_fin - oom_inicio} procesos matados por falta de memoria (oom_kill)"
                  " durante la pasada; los mutantes que los vieron se repitieron", flush=True)
        if (pico := pico_memoria(cg)) is not None:
            print(f"memoria: pico de {pico // 2**20} MiB en el cgroup de este proceso", flush=True)
    # Aquí solo se llega sin excepción: la pasada acabó entera.
    if BASES is not None and BASES.tiempos:
        anadir_resultado(resultados, {"tipo": "base", "pasada": pasada, "lista": lista, "fases": [
            {"fase": f"base:{s}", "s": round(t, 2)} for s, t in BASES.tiempos.items()]})
    if filas:
        for linea in resumen(filas):
            print(linea, flush=True)
    anadir_resultado(resultados, {"tipo": "fin", "pasada": pasada, "lista": lista,
                                  "malos": sorted(malos)})
    if muertos and not no_fiable:
        apuntar_matanzas(registro, muertos)
    return [n for n in elegidos if n in malos], no_fiable


def parar_cola(hilos):
    """Que no empiece nada más: ni tareas de la cola ni suites."""
    _PARANDO.set()
    hilos.shutdown(wait=False, cancel_futures=True)


def esperar_hilos(hilos):
    """Espera a que paren los hilos (sus suites ya están matadas): hasta entonces no se puede quitar
    la foto, de la que copian. Otro Ctrl-C mientras tanto para la cola, mata ya con SIGKILL y sigue
    esperando. Devuelve si lo hubo."""
    interrumpido = False
    while True:
        try:
            hilos.shutdown(wait=True)
            return interrumpido
        except KeyboardInterrupt:
            interrumpido = True
            parar_cola(hilos)
            matar_grupos(gracia=0)


def final(malos, corridos, total, modo, no_fiable=()):
    """La última línea, la que se pega en la solicitud: qué quedó, cuántos se corrieron y cómo
    (pasada entera, nombrados o --desde REF). Si la pasada no es fiable, empieza diciéndolo."""
    linea = f"no muertos: {malos} ({corridos} de {total} mutantes; {modo})"
    if no_fiable:
        return (f"NO FIABLE ({len(no_fiable)}), los MUERTO no valen; {linea}")
    return linea


def leer_json(ruta):
    try:
        with open(ruta, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


# Los grupos de procesos de las suites en curso (cada una, en su sesión: un Ctrl-C de la terminal no
# les llega), para pararlas si la pasada se para. Con el cerrojo, una suite o está aquí o no empieza:
# matar_grupos pone _PARANDO antes de mirar, y ejecutar lo mira antes de lanzar.
_GRUPOS = set()
_CERROJO_GRUPOS = threading.Lock()
_PARANDO = threading.Event()

# Segundos entre SIGTERM y SIGKILL al parar: scripts/entorno.sh quita su demonio al recibir
# SIGTERM (y el contenedor tiene 10 s para parar), y Playwright cierra sus navegadores, que van en
# otro grupo.
GRACIA = 15


class Parado(Exception):
    """La pasada se está parando: no se lanza ninguna suite más."""


def _senal(grupos, senal):
    for g in grupos:
        try:
            os.killpg(g, senal)
        except ProcessLookupError:
            pass


def _vivo(grupo):
    """Si el grupo tiene algún proceso que no sea un zombi. killpg(grupo, 0) cuenta también los
    zombis: en un contenedor cuyo PID 1 no recoge a los huérfanos (el de un trabajo de CI), un hijo
    de la suite ya muerto seguiría «vivo» para siempre. Sin /proc, como killpg."""
    try:
        os.killpg(grupo, 0)
    except ProcessLookupError:
        return False
    try:
        nombres = os.listdir("/proc")
    except OSError:
        return True
    for d in nombres:
        if not d.isdigit():
            continue
        try:
            with open(f"/proc/{d}/stat", encoding="utf-8", errors="replace") as fh:
                stat = fh.read()
        except OSError:
            continue  # se fue mientras se miraba
        # «pid (comm) estado ppid pgrp …»: comm puede llevar espacios y paréntesis.
        campos = stat[stat.rfind(")") + 2:].split()
        if len(campos) >= 3 and campos[2] == str(grupo) and campos[0] != "Z":
            return True
    return False


def _podar():
    """Quita de _GRUPOS los que ya no tienen ningún proceso (con el cerrojo tomado)."""
    for g in [g for g in _GRUPOS if not _vivo(g)]:
        _GRUPOS.discard(g)


def _rematar(p):
    """SIGKILL al grupo de `p` si sigue vivo, y recoge `p`."""
    if _vivo(p.pid):
        _senal({p.pid}, signal.SIGKILL)
    p.wait()


def matar_grupos(grupos=None, gracia=None):
    """Para las suites: SIGTERM a cada grupo (`grupos`, o todos los que corren, y entonces ninguna
    empieza ya), y SIGKILL a los que sigan tras `gracia` segundos (GRACIA)."""
    if grupos is None:
        _PARANDO.set()
        with _CERROJO_GRUPOS:
            grupos = set(_GRUPOS)
    _senal(grupos, signal.SIGTERM)
    limite = time.monotonic() + (GRACIA if gracia is None else gracia)
    while grupos and time.monotonic() < limite:
        time.sleep(0.1)
        grupos = {g for g in grupos if _vivo(g)}
    _senal({g for g in grupos if _vivo(g)}, signal.SIGKILL)


def _medir(fase, segundos, codigo):
    """Apunta una orden de este mutante (ver _MEDIDA): su fase y lo que tardó, y si murió por una
    señal que no le mandó el corredor (código negativo)."""
    fases = getattr(_MEDIDA, "fases", None)
    if fases is not None and fase:
        fases.append({"fase": fase, "s": round(segundos, 2)})
    if codigo is not None and codigo < 0 and fases is not None:
        _MEDIDA.senal = True


def ejecutar(args, cwd, env, plazo, registro=None, fase=None):
    """Corre una suite y espera. Si pasa el plazo, mata el grupo entero de procesos (npx, node y lo
    que hayan lanzado) y devuelve False: un mutante que cuelga una suite es un ERROR, no una muerte ni
    un corredor que se cae. Con `registro`, lo que escribe la suite queda en ese fichero (para saber,
    si se cuelga o no corre, dónde). Con `fase`, lo que tardó queda en las medidas del mutante. Si la
    pasada se para (`matar_grupos`), lanza Parado; un Ctrl-C (la copia sin mutar, en el hilo
    principal) en cuanto el grupo existe, también mientras se le da tiempo, acaba en SIGKILL a su
    grupo. El grupo sigue en _GRUPOS mientras le quede algún proceso (uno que se fue a segundo plano
    también): así, parar lo alcanza."""
    salida = open(registro, "w", encoding="utf-8") if registro else subprocess.DEVNULL
    p = None
    inicio = time.monotonic()
    try:
        with _CERROJO_GRUPOS:
            _podar()
            if _PARANDO.is_set():
                raise Parado()
            p = subprocess.Popen(args, cwd=cwd, env=env, stdout=salida, stderr=subprocess.STDOUT,
                                 start_new_session=True)
            _GRUPOS.add(p.pid)
        try:
            p.wait(timeout=plazo)
        except subprocess.TimeoutExpired:
            _senal({p.pid}, signal.SIGKILL)
            p.wait()
            _medir(fase, time.monotonic() - inicio, None)
            return False
    except BaseException:
        if p is not None:
            try:
                matar_grupos({p.pid})
            finally:
                _rematar(p)  # aunque otro Ctrl-C cortara matar_grupos
        raise
    finally:
        if registro:
            salida.close()
        if p is not None:
            with _CERROJO_GRUPOS:
                if not _vivo(p.pid):
                    _GRUPOS.discard(p.pid)
    if _PARANDO.is_set():
        raise Parado()
    _medir(fase, time.monotonic() - inicio, p.returncode)
    return True


def fallidas_vitest(v):
    """Las pruebas que fallaron en un informe JSON de Vitest: «fichero › prueba»."""
    return [f"{os.path.basename(tf.get('name', ''))} › {a.get('title', '')}"
            for tf in (v or {}).get("testResults", [])
            for a in tf.get("assertionResults", []) if a.get("status") == "failed"]


def fallidas_playwright(p):
    """Las pruebas que fallaron en un informe JSON de Playwright: «fichero › prueba [navegador]»."""
    fuera = []

    def recorrer(s):
        for spec in s.get("specs", []):
            for t in spec.get("tests", []):
                if t.get("status") == "unexpected":
                    fuera.append(f"{os.path.basename(spec.get('file', ''))} › {spec.get('title', '')}"
                                 f" [{t.get('projectName', '')}]")
        for sub in s.get("suites", []):
            recorrer(sub)

    for s in (p or {}).get("suites", []):
        recorrer(s)
    return fuera


def caida(suite, fallidas):
    """Una suite que mató al mutante, con las pruebas que cayeron: así se ve *qué* lo mató (una
    prueba que cae por otra cosa, por ejemplo un plazo con la máquina cargada, es una prueba
    inestable que hay que arreglar, no una muerte)."""
    return f"{suite} ({'; '.join(fallidas) or 'sin nombre'})"


def correr_suite(d, suite, *, hilos, fase=None, **filtro):
    """Una suite de este corredor en la copia `d`, sin demonio: las unitarias (Vitest) o las de
    navegador (Playwright, contra el servidor de Vite de la copia). -> Veredicto."""
    entorno = dict(os.environ, MAE_WEB_PUERTO=str(puerto_libre()), **cache_vite(d))
    if suite == "unidad":
        return vitest(d, "unidad", entorno, hilos, fase=fase, **filtro)
    if suite == "navegador":
        return playwright(d, entorno, hilos, fase=fase, **filtro)
    raise ValueError(f"suite desconocida: {suite}")


SUITES = ("unidad", "navegador")


def correr(d, fichero=None, asesino=None, *, hilos):
    """Devuelve (suites con pruebas que fallan, suites que no llegaron a correr o no cargan).

    Primero la prueba que lo mató la última vez (`asesino`), después las unitarias que importan
    `fichero`, después las suites enteras (SUITES), cada una con su línea base. Basta con una
    prueba que caiga: cada suite para en el primer fallo (--bail=1, --max-failures=1) y la de
    navegador, la cara, solo corre si las unitarias no mataron al mutante. `hilos`: los de cada
    Vitest y cada Playwright (`hilos_por_mutante`), los mismos sin mutar que con cada mutante.
    """
    def suite(d_, s, **k):
        return correr_suite(d_, s, hilos=hilos, **k)

    entorno = dict(os.environ, MAE_WEB_PUERTO=str(puerto_libre()), **cache_vite(d))
    if asesino:
        caidas = asesino_primero(d, asesino, suite)
        if caidas:
            return caidas, []
    if fichero:
        caidas = relacionadas(d, fichero, entorno, hilos)
        if caidas:
            return caidas, []
    return suites_enteras(d, SUITES, suite)


# Los informes de una copia sin mutar que no pasó: la copia se borra al acabar, y la línea solo dice
# qué prueba cayó, no por qué (pruebas/test_mutar.py lo fija).
CANARIOS_FALLIDOS = os.path.join(RAIZ, ".cache", "canarios-fallidos")


def guardar_informes(d, nombre):
    """Los informes de las suites (vitest*.json, playwright*.json) y los registros (.log) de la copia
    `d`, en CANARIOS_FALLIDOS; dice dónde. No los .json del proyecto (la copia es el árbol entero)."""
    if not os.path.isdir(d):
        return f"(la copia {d} ya no está)"
    destino = os.path.join(CANARIOS_FALLIDOS,
                           f"{nombre.replace('/', '_').replace(' ', '_')}-{time.strftime('%Y%m%d-%H%M%S')}")
    os.makedirs(destino, exist_ok=True)
    for f in os.listdir(d):
        informe = f.endswith(".json") and f.startswith(("vitest", "playwright"))
        if (informe or f.endswith(".log")) and os.path.isfile(os.path.join(d, f)):
            shutil.copy2(os.path.join(d, f), destino)
    return destino


# Quién mató a cada mutante la última vez, en el repositorio (cada copia de trabajo nueva lo tiene):
# {mutante: {suite, fichero, prueba[, proyecto]}}. Solo lo escribe una pasada que acaba entera.
REGISTRO = os.path.join(RAIZ, ".cache", "mutantes", "asesinos-mae-org.json")
# Los resultados de cada pasada, una línea JSON por mutante en cuanto se sabe (--continuar los lee).
RESULTADOS = os.path.join(RAIZ, ".cache", "mutantes", "resultados-mae-org.jsonl")
LISTA = "mae-org"


def main(argv):
    argv, continuar = quitar_continuar(argv)
    try:
        elegidos = elegir(argv, M, REGISTRO)
        _, _, modo, trabajos = leer_argumentos(argv, M)
    except Uso as e:
        print(f"uso: {e}", flush=True)
        return 2
    if not elegidos:
        print(final([], 0, len(M), modo), flush=True)
        return 0
    try:
        instantanea()
        r = mutar(elegidos, trabajos, continuar)
    except SinBase as e:
        print(str(e), flush=True)
        r = None
    finally:
        quitar_instantanea()
    return cerrar(r, len(elegidos), len(M), modo)


def cerrar(r, corridos, total, modo):
    """La última línea y el código de salida, con el resultado de `mutar` (None si la copia sin mutar
    no pasó): 1 si algo no salió MUERTO, o si la pasada no es fiable."""
    if r is None:
        return 1
    malos, no_fiable = r
    for motivo in no_fiable:
        print(f"no fiable: {motivo}", flush=True)
    print(final(malos, corridos, total, modo, no_fiable), flush=True)
    return 1 if malos or no_fiable else 0


def mutar(elegidos, trabajos=1, continuar=False):
    """Corre los mutantes `elegidos`: (los que no salen MUERTO, por qué la pasada no es fiable). La
    línea base de cada suite, la primera vez que un mutante la necesita (`Bases`); si no pasa,
    SinBase. Cada MUERTO, confirmado sin mutar (`confirmar`)."""
    global BASES
    hilos = hilos_por_mutante(trabajos)
    print(f"{trabajos} a la vez, {hilos} hilos cada uno", flush=True)
    BASES = Bases(copia, lambda d, s: correr_suite(d, s, hilos=hilos, fase=f"base:{s}"),
                  al_fallar=lambda d, n: f"; informes: {guardar_informes(d, n)}")
    LINEA_BASE.clear()

    def confirmar_(d, quien):
        return confirmar(d, quien, lambda d_, s, **k: correr_suite(d_, s, hilos=hilos, **k))

    try:
        return ejecutar_mutantes(elegidos, M, REGISTRO, copia,
                                 lambda d, _n, f, a: correr(d, f, a, hilos=hilos), trabajos,
                                 resultados=RESULTADOS, lista=LISTA, continuar=continuar,
                                 confirmar_fn=confirmar_)
    finally:
        BASES = None

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
