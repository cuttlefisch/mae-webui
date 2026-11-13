# SPDX-License-Identifier: GPL-3.0-or-later
"""Mutantes del cliente de mae-daemon (src/demonio/), del puente (desarrollo/puente.ts), del núcleo
del editor (src/editor/) y de la siembra: cada uno quita un mecanismo y alguna prueba tiene que caer (ADR-0013).

Corre las pruebas unitarias y las del entorno (pruebas/entorno/, contra el demonio de verdad), cada
suite del entorno y del navegador con un demonio de usar y tirar nuevo (scripts/entorno.sh pruebas):
hace falta la imagen (scripts/entorno.sh construir), no el demonio de desarrollo. Las copias enlazan
node_modules y .cache/entorno (las identidades). Lo demás, como en pruebas/mutar_mae_org.py: un
mutante solo cuenta como muerto si fallan aserciones; una suite que no corre es un ERROR. También
como allí: la foto de la copia de trabajo, las pruebas unitarias del fichero primero, la línea base de
las pruebas que pasan en cada suite, sin caché de módulos en disco, --desde REF, varios a la vez con
los núcleos repartidos, los canarios y cómo se para.

Uso, desde la raíz:
  python3 pruebas/mutar_demonio.py [--desde REF] [--trabajos N] [nombre-de-mutante ...]
Antes de cada pull request, la pasada entera (sin --desde): docs/contribuir.org.
"""
import hashlib
import os
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mutar_mae_org as base  # noqa: E402

RAIZ = base.RAIZ

M = {
    # la vuelta de la prueba de la siembra de MAE (desarrollo/comparar-exportado.ts)
    'comparación de la siembra: sin comparar los bytes': ('desarrollo/comparar-exportado.ts',
        'if (!readFileSync(join(dir, r)).equals(Buffer.from(cambiado ?? v.n, "utf-8")))', 'if (false)'),
    'comparación de la siembra: sin los ficheros de más': ('desarrollo/comparar-exportado.ts',
        'for (const r of vistos) if (!esperados.has(r)) problemas.push(', 'for (const r of vistos) if (false) problemas.push('),
    'comparación de la siembra: sin los que faltan': ('desarrollo/comparar-exportado.ts',
        '    if (!vistos.includes(r)) {\n', '    if (false) {\n'),
    # el enlace a otro nodo en la página del editor
    'enlace: el buscador sin los nodos del índice': ('src/editor/pagina.ts',
        '  nodosIndice = nodos;\n', ''),
    'enlace: sin Ctrl+K en la página': ('src/editor/pagina.ts',
        '      elegirNodo,\n    ),', '    ),'),
    # la barra de formato en la página del editor
    'barra: el botón de formato no la pinta': ('src/editor/pagina.ts',
        '  pintarBotonFormato();\n  pintarBarra();\n', '  pintarBotonFormato();\n'),
    'barra: un cambio de rol no la pinta': ('src/editor/pagina.ts',
        '  pintarModo();\n  pintarBarra();\n  cabecera.pintar();\n  for (const f of fichas) f.pintar();\n};', '  pintarModo();\n  cabecera.pintar();\n  for (const f of fichas) f.pintar();\n};'),
    'barra: no se pinta al abrir': ('src/editor/pagina.ts',
        '\npintarModo();\npintarBarra();\n', '\npintarModo();\n'),
    'barra: activa en solo lectura': ('src/editor/pagina.ts',
        'nodo.modo.soloLectura || nodo.modo.parado !== undefined);', 'nodo.modo.parado !== undefined);'),
    # marcos
    "longitud en unidades UTF-16": ("src/demonio/marcos.ts",
        "`Content-Length: ${String(cuerpo.length)}\\r\\n\\r\\n`",
        "`Content-Length: ${String(JSON.stringify(mensaje).length)}\\r\\n\\r\\n`"),
    "cabecera sensible a la caja": ("src/demonio/marcos.ts",
        '.toLowerCase() !== "content-length"', ' !== "Content-Length"'),
    "acepta Content-Length no numérico": ("src/demonio/marcos.ts",
        "if (!/^[0-9]+$/.test(valor))", "if (false)"),
    "sin límite de cuerpo al leer": ("src/demonio/marcos.ts",
        "  if (largo > MAX_CUERPO) {", "  if (false) {"),
    "sin límite de cuerpo al enviar": ("src/demonio/marcos.ts",
        "  if (cuerpo.length > MAX_CUERPO) {", "  if (false) {"),
    "sin límite de cabecera": ("src/demonio/marcos.ts",
        "if (fin > MAX_CABECERA || (fin < 0 && this.pendiente.length > MAX_CABECERA)) {",
        "if (false) {"),
    "cabecera terminada sin límite": ("src/demonio/marcos.ts",
        "if (fin > MAX_CABECERA || (fin < 0", "if ((fin < 0"),
    "Content-Length repetido vale": ("src/demonio/marcos.ts",
        '    if (largo !== undefined) throw new MarcoInvalido("Content-Length repetido");\n', ""),
    "UTF-8 inválido se sustituye": ("src/demonio/marcos.ts",
        "        cuerpo = UTF8_ESTRICTO.decode(bytes);", '        cuerpo = bytes.toString("utf8");'),
    "serie con relleno": ("src/demonio/identidad.ts",
        "serie[0] = ((serie[0] ?? 0) & 0x3f) | 0x40;", "serie[0] = (serie[0] ?? 0) & 0x7f;"),
    "fechas de 2050 en UTCTime": ("src/demonio/identidad.ts",
        "return d.getUTCFullYear() < 2050", "return true"),
    "no espera al cuerpo entero": ("src/demonio/marcos.ts",
        "      if (this.pendiente.length < inicio + largo) return mensajes;\n", ""),
    "un mensaje por trozo": ("src/demonio/marcos.ts",
        "        mensajes.push(JSON.parse(cuerpo));\n",
        "        mensajes.push(JSON.parse(cuerpo));\n        return mensajes;\n"),
    "marco sin Content-Length vale": ("src/demonio/marcos.ts",
        'if (largo === undefined) throw new MarcoInvalido("marco sin Content-Length");',
        "if (largo === undefined) return 0;"),
    # identidad
    "huella con relleno": ("src/demonio/identidad.ts",
        '.digest("base64").replace(/=+$/, "")', '.digest("base64")'),
    "huella de otros bytes": ("src/demonio/identidad.ts",
        "  return spki.subarray(12);", "  return spki.subarray(0, 32);"),
    "acepta cualquier clave": ("src/demonio/identidad.ts",
        "if (spki.length !== 44 || !spki.subarray(0, 12).equals(PREFIJO_SPKI_ED25519)) {",
        "if (false) {"),
    "etiqueta sin validar": ("src/demonio/identidad.ts",
        "if (!/^[A-Za-z0-9._-]+$/.test(etiqueta))", "if (false)"),
    "certificado firmado con otra clave": ("src/demonio/identidad.ts",
        "const firma = sign(null, tbs, privada);",
        'const firma = sign(null, tbs, generateKeyPairSync("ed25519").privateKey);'),
    # kb
    "época en big-endian": ("src/demonio/kb.ts",
        "(epoca >> (8n * i))", "(epoca >> (8n * (7n - i)))"),
    "sin plegar a 53 bits": ("src/demonio/kb.ts",
        "(h ^ (h >> 53n)) & mascara53", "h & mascara53"),
    "huella en UTF-16": ("src/demonio/kb.ts",
        "for (const b of new TextEncoder().encode(huellaMiembro)) paso(b);",
        "for (const c of huellaMiembro) paso(c.charCodeAt(0) & 0xff);"),
    "época sin validar": ("src/demonio/kb.ts",
        'if (epoca < 0n || epoca > MASCARA_64) throw new RangeError("la época es un u64");', ""),
    "idCliente ignorado": ("src/demonio/kb.ts",
        "  if (idCliente !== undefined) doc.clientID = idCliente;\n", ""),
    "sin manifiesto": ("src/demonio/kb.ts",
        "for (const n of nodos) manifiesto.set(n.id, n.titulo);", ""),
    "body como texto plano": ("src/demonio/kb.ts",
        'raiz.set("body", new Y.Text(n.cuerpo));', 'raiz.set("body", n.cuerpo);'),
    "sin lease": ("src/demonio/kb.ts",
        '    raiz.set("leases", new Y.Map());\n', ""),
    # conexión
    "sin comprobar la huella del demonio": ("src/demonio/conexion.ts",
        "if (vista !== op.huellaDemonio) {", "if (false) {"),
    "envía antes de comprobar": ("src/demonio/conexion.ts",
        "      socket.once(\"secureConnect\", () => {\n        reloj.quitar(plazo);\n",
        "      socket.once(\"secureConnect\", () => {\n        reloj.quitar(plazo);\n"
        "        socket.write(enmarcar({ jsonrpc: \"2.0\", id: 0, method: \"$/ping\" }));\n"),
    "sin plazo para el saludo": ("src/demonio/conexion.ts",
        "op.plazoMs ?? 10_000", "(op.plazoMs ?? 10_000) * 1000"),
    "respuestas por orden de llegada": ("src/demonio/conexion.ts",
        "const p = typeof id === \"string\" ? this.pendientes.get(id) : undefined;",
        "const p = this.pendientes.values().next().value;"),
    "un error como resultado": ("src/demonio/conexion.ts",
        "      if (error) {", "      if (false) {"),
    "al morir, lo pendiente queda colgado": ("src/demonio/conexion.ts",
        "    for (const p of this.pendientes.values()) p.mal(e);\n", ""),
    "alMorir tardío no avisa": ("src/demonio/conexion.ts",
        "    if (this.muerto) oyente(this.muerto);\n    else this.alCerrar.push(oyente);",
        "    this.alCerrar.push(oyente);"),
    "acepta lo que no es un objeto": ("src/demonio/conexion.ts",
        'if (typeof m !== "object" || m === null || Array.isArray(m)) {', "if (m === null) {"),
    "sin TLS 1.3 como mínimo": ("src/demonio/conexion.ts",
        '        minVersion: "TLSv1.3",\n', ""),
    "el reloj de siempre no quita el plazo": ("src/demonio/conexion.ts",
        "    clearTimeout(t as ReturnType<typeof setTimeout>);", "    void t;"),
    "el plazo del saludo sigue corriendo": ("src/demonio/conexion.ts",
        "      socket.once(\"secureConnect\", () => {\n        reloj.quitar(plazo);\n",
        "      socket.once(\"secureConnect\", () => {\n"),
    "una petición que no se envía queda colgada": ("src/demonio/conexion.ts",
        "        this.pendientes.delete(id);\n        mal(e instanceof Error ? e : new Error(String(e)));\n",
        "        this.pendientes.delete(id);\n"),
    "un oyente roto no corta": ("src/demonio/conexion.ts",
        "        this.morir(e instanceof Error ? e : new Error(String(e)));\n        return;\n      }\n    }\n  }",
        "        return;\n      }\n    }\n  }"),
    "enviar acepta identificadores reservados": ("src/demonio/conexion.ts",
        "if (typeof id === \"string\" && id.startsWith(PREFIJO_PEDIR)) {", "if (false) {"),
    "enviar deja pasar el id de una petición en curso": ("src/demonio/conexion.ts",
        "if (typeof id === \"string\" && id.startsWith(PREFIJO_PEDIR)) {",
        "if (typeof id === \"string\" && id.startsWith(PREFIJO_PEDIR) && !this.pendientes.has(id)) {"),
    "sigue entregando tras morir": ("src/demonio/conexion.ts",
        "        if (this.muerto) return;\n        this.recibir(m);", "        this.recibir(m);"),
    "un marco roto no mata": ("src/demonio/conexion.ts",
        "        this.morir(e instanceof Error ? e : new Error(String(e)));\n        return;\n      }\n      for (const m of mensajes)",
        "        return;\n      }\n      for (const m of mensajes)"),
    # identidades
    "clave legible por todos": ("desarrollo/identidades.ts",
        "writeFileSync(`${base}.key.nueva`, i.clave, { mode: 0o600 });",
        "writeFileSync(`${base}.key.nueva`, i.clave, { mode: 0o644 });"),
    "directorio del entorno abierto": ("desarrollo/identidades.ts",
        "  if (d.cerrarEntorno) chmodSync(d.entorno, 0o700);\n", ""),
    "se cierra cualquier directorio del entorno": ("desarrollo/identidades.ts",
        "  if (d.cerrarEntorno) chmodSync(d.entorno, 0o700);\n", "  chmodSync(d.entorno, 0o700);\n"),
    "el lector, con un rol que escribe": ("desarrollo/semilla.ts",
        '    member: huellaEditor("lector"),\n    role: "viewer",', '    member: huellaEditor("lector"),\n    role: "editor",'),
    "una página que no se escribe para la pasada": ("src/lector/almacen.ts",
        "      // Una página que no se puede escribir es un error de ese nodo, no de la pasada entera.\n",
        "      // Una página que no se puede escribir es un error de ese nodo, no de la pasada entera.\n      throw e;\n"),
    "sin podar": ("src/lector/almacen.ts",
        "    this.destino.podar(", "    void ("),
    "sin el estado de la pasada": ("src/lector/almacen.ts",
        "    this.destino.escribirEstado({", "    void ({"),
    "truncado sin decir se da por entero": ("src/lector/fuente-mae.ts",
        'if (typeof r["body_truncated"] !== "boolean") {', "if (false) {"),
    "un nombre largo tal cual": ("src/lector/destino-ficheros.ts",
        "Buffer.byteLength(codificado) <= LARGO_MAXIMO", "true"),
    "lo que quedó a medias se queda": ("src/lector/destino-ficheros.ts",
        "if (f.endsWith(TEMPORAL) && !vivo(f)) rmSync(", "if (false) rmSync("),
    "el temporal de otro usuario no cuenta como vivo": ("src/lector/destino-ficheros.ts",
        'return (e as NodeJS.ErrnoException).code === "EPERM";', "return false;"),
    "se borra el temporal de otro que sigue escribiendo": ("src/lector/destino-ficheros.ts",
        "if (f.endsWith(TEMPORAL) && !vivo(f)) rmSync(", "if (f.endsWith(TEMPORAL)) rmSync("),
    "se escribe sin renombrar": ("src/lector/destino-ficheros.ts",
        "    writeFileSync(temporal, contenido);\n    renameSync(temporal, ruta);", "    writeFileSync(ruta, contenido);\n    void temporal;"),
    "el guion acepta cualquier espera": ("desarrollo/lector.ts",
        "if (!Number.isInteger(espera) || espera < 100) {", "if (false) {"),
    "un directorio que ya existía no se cierra": ("desarrollo/identidades.ts",
        "  chmodSync(d.identidades, 0o700);\n", ""),
    "la clave no es lo último": ("desarrollo/identidades.ts",
        "  if (!existsSync(`${base}.key`)) {", "  if (!existsSync(`${base}.linea`)) {"),
    "huella de cualquier línea": ("desarrollo/entorno.ts",
        'if (algoritmo !== "mae-ed25519" || clave === undefined || !/^[A-Za-z0-9+/]{43}=$/.test(clave)) {',
        "if (clave === undefined) {"),
    # puente
    "puente sin comprobar el Host": ("desarrollo/puente.ts",
        "if (host !== `127.0.0.1:${String(puerto)}` && host !== `localhost:${String(puerto)}`) {",
        "if (false) {"),
    "puente sin comprobar el Origin": ("desarrollo/puente.ts",
        'if (typeof origen !== "string" || !origenes.includes(origen)) {', "if (false) {"),
    "puente sin Origin vale": ("desarrollo/puente.ts",
        'if (typeof origen !== "string" || !origenes.includes(origen)) {',
        'if (typeof origen === "string" && !origenes.includes(origen)) {'),
    "puente con editor por omisión": ("desarrollo/puente.ts",
        '  if (editor === undefined) return { estado: 404, motivo: "ruta sin editor" };\n  return { editor };',
        '  return { editor: editor ?? "editor-a" };'),
    "puente con ruta por prefijo": ("desarrollo/puente.ts",
        "EDITORES.find((e) => ruta === `/${e}`)", "EDITORES.find((e) => ruta?.startsWith(`/${e}`))"),
    "puente escucha en todas las direcciones": ("desarrollo/puente.ts",
        'servidor.listen(op.puerto, "127.0.0.1", () => {', 'servidor.listen(op.puerto, "::", () => {'),
    "puente siempre como editor-a": ("desarrollo/puente.ts",
        "() => op.abrir(editor));", '() => op.abrir("editor-a"));'),
    "puente escucha en todas las direcciones IPv4": ("desarrollo/puente.ts",
        'servidor.listen(op.puerto, "127.0.0.1", () => {', 'servidor.listen(op.puerto, "0.0.0.0", () => {'),
    "puente abre la sesión antes del saludo": ("desarrollo/puente.ts",
        "    wss.handleUpgrade(req, socket, cabeza, (ws) => {\n      const sesion = Promise.resolve().then(() => op.abrir(editor));\n",
        "    const sesion = Promise.resolve().then(() => op.abrir(editor));\n"
        "    wss.handleUpgrade(req, socket, cabeza, (ws) => {\n"),
    "puente: un abrir que lanza tumba el proceso": ("desarrollo/puente.ts",
        "const sesion = Promise.resolve().then(() => op.abrir(editor));", "const sesion = op.abrir(editor);"),
    "puente: el rechazo deja el socket medio abierto": ("desarrollo/puente.ts",
        '  socket.once("finish", () => socket.destroy());\n', ""),
    "puente: lo que venía de camino pasa": ("desarrollo/puente.ts",
        "    if (ws.readyState !== ws.OPEN) return;\n    const leido", "    const leido"),
    "puente: cerrar no cierra los WebSocket": ("desarrollo/puente.ts",
        "          for (const ws of wss.clients) ws.terminate();\n", ""),
    "puente: cerrar deja las conexiones a medio llegar": ("desarrollo/puente.ts",
        "          servidor.closeAllConnections();\n", ""),
    "puente: cerrar no espera a los WebSocket": ("desarrollo/puente.ts",
        "await Promise.all([...cerrados, servidorCerrado]);", "await servidorCerrado;"),
    "puente: motivoCorto cuadrático": ("desarrollo/puente.ts",
        "  let bytes = 0;\n  let fin = 0;\n  for (const c of motivo) {\n",
        "  let cs = Array.from(motivo);\n  while (Buffer.byteLength(cs.join(\"\")) > 123) cs = cs.slice(0, -1);\n"
        "  if (cs.length >= 0) return cs.join(\"\");\n  let bytes = 0;\n  let fin = 0;\n  for (const c of motivo) {\n"),
    "puente: límite de espera menor": ("desarrollo/puente.ts",
        "export const MAX_ESPERA = MAX_CUERPO;", "export const MAX_ESPERA = MAX_CUERPO / 2;"),
    "puente: el límite de espera deja fuera el justo": ("desarrollo/puente.ts",
        "    if (bytesEnEspera > MAX_ESPERA) {", "    if (bytesEnEspera >= MAX_ESPERA) {"),
    "arranque sin manejar SIGTERM": ("desarrollo/arrancar-puente.ts",
        'for (const senal of ["SIGINT", "SIGTERM"] as const)', 'for (const senal of ["SIGINT"] as const)'),
    "puente sin oyente de error": ("desarrollo/puente.ts",
        '  ws.on("error", () => undefined);\n', ""),
    "puente sin maxPayload": ("desarrollo/puente.ts",
        "    maxPayload: MAX_CUERPO,\n", ""),
    "puente sin límite de espera": ("desarrollo/puente.ts",
        "    if (bytesEnEspera > MAX_ESPERA) {", "    if (false) {"),
    "puente deja pasar binario": ("desarrollo/puente.ts",
        "if (binario || !Buffer.isBuffer(datos))", "if (!Buffer.isBuffer(datos))"),
    "puente deja pasar lo que no es un objeto": ("desarrollo/puente.ts",
        'if (typeof m !== "object" || m === null || Array.isArray(m)) {', "if (m === null) {"),
    "puente no corta el motivo": ("desarrollo/puente.ts",
        "  ws.close(codigo, motivoCorto(motivo));", "  ws.close(codigo, motivo);"),
    "puente: cerrar el navegador no cierra la sesión": ("desarrollo/puente.ts",
        "    sesion?.cerrar();\n", ""),
    "puente: la sesión que llega tarde queda abierta": ("desarrollo/puente.ts",
        "        s.cerrar();\n        return;", "        return;"),
    "puente: la muerte de la sesión no cierra": ("desarrollo/puente.ts",
        "        cerrarWs(ws, 1011, `demonio: ${e.message}`);\n", ""),
    "puente: sin sesión no se cierra": ("desarrollo/puente.ts",
        "    (e: unknown) => {\n", "    (e: unknown) => {\n      if (e) return;\n"),
    "puente pierde lo que esperaba": ("desarrollo/puente.ts",
        "for (const m of espera.splice(0)) {", "for (const m of espera.splice(0, 0)) {"),
    "puente: un envío rechazado no cierra": ("desarrollo/puente.ts",
        "      cerrarWs(ws, 1008, e instanceof Error ? e.message : String(e));", "      void e;"),
    "puente no pasa nada al navegador": ("desarrollo/puente.ts",
        "if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));", "if (false) ws.send(JSON.stringify(m));"),
    "arranque del puente con otro origen": ("desarrollo/arrancar-puente.ts",
        "const origenes = origenesDeVite(puertoVite());", "const origenes = origenesDeVite(5179);"),
    # puente: identidad
    "puente/identidad también va al demonio": ("desarrollo/puente.ts",
        "result: identidad }),\n      );\n      return;\n", "result: identidad }),\n      );\n"),
    # editor: autoridad
    "autoridad sin rebasar": ("src/editor/autoridad.ts",
        "const rebasados = rebaseUpdates(cambios, this.aceptados.slice(version - this.base));",
        "const rebasados = cambios;"),
    "autoridad rebasa sin la base": ("src/editor/autoridad.ts",
        "rebaseUpdates(cambios, this.aceptados.slice(version - this.base));",
        "rebaseUpdates(cambios, this.aceptados.slice(version));"),
    "desde sin la base": ("src/editor/autoridad.ts",
        "    return this.aceptados.slice(version - this.base);", "    return this.aceptados.slice(version);"),
    "autoridad deja partir caracteres": ("src/editor/autoridad.ts",
        "      if (parteUnCaracter(texto, c.changes)) {", "      if (false) {"),
    "autoridad no es todo o nada": ("src/editor/autoridad.ts",
        "      texto = c.changes.apply(texto);\n", "      texto = c.changes.apply(texto);\n      this.actual = texto;\n"),
    "externo deja partir caracteres": ("src/editor/autoridad.ts",
        "    if (parteUnCaracter(this.actual, changes)) {", "    if (false) {"),
    "textoDe parte también por \\r": ("src/editor/autoridad.ts",
        'return Text.of(cadena.split("\\n"));', "return Text.of(cadena.split(/\\r\\n?|\\n/));"),
    "parteUnCaracter no mira lo insertado": ("src/editor/autoridad.ts",
        '    if (!insertado.sliceString(0, insertado.length, "\\n").isWellFormed()) malo = true;\n', ""),
    "recortar no recorta": ("src/editor/autoridad.ts",
        "    this.aceptados.splice(0, version - this.base);\n", ""),
    "una pestaña puede usar el identificador de MAE": ("src/editor/autoridad.ts",
        "    if (cambios.some((c) => c.clientID === ID_EXTERNO)) {", "    if (false) {"),
    "versión sin validar al empujar": ("src/editor/autoridad.ts",
        "  empujar(version: number, cambios: readonly Update[], topeBytes = 0): CambioAceptado[] {\n    if (!Number.isInteger(version) || version < this.base || version > this.version) {",
        "  empujar(version: number, cambios: readonly Update[], topeBytes = 0): CambioAceptado[] {\n    if (false) {"),
    # editor: Y.Text y CodeMirror
    "ChangeSet sin separador \\n": ("src/editor/yjs.ts",
        'return ChangeSet.of(cambios, longitudAntes, "\\n");', "return ChangeSet.of(cambios, longitudAntes);"),
    "insertar avanza en el delta": ("src/editor/yjs.ts",
        "      cambios.push({ from: pos, insert: op.insert });\n",
        "      cambios.push({ from: pos, insert: op.insert });\n      pos += op.insert.length;\n"),
    "aplicar a Y.Text de delante atrás": ("src/editor/yjs.ts",
        "  const tramos = tramosDe(texto, changes);\n  for (let i = tramos.length - 1; i >= 0; i--) {\n    const t = tramos[i];\n    if (t === undefined) continue;\n    if (t.hasta > t.desde) texto.delete(",
        "  const tramos = tramosDe(texto, changes);\n  for (let i = 0; i < tramos.length; i++) {\n    const t = tramos[i];\n    if (t === undefined) continue;\n    if (t.hasta > t.desde) texto.delete("),
    "en partes de delante atrás": ("src/editor/yjs.ts",
        "  for (let i = tramos.length - 1; i >= 0; i--) {\n    const t = tramos[i];\n    if (t === undefined) continue;\n    if (t.hasta > t.desde) {",
        "  for (let i = 0; i < tramos.length; i++) {\n    const t = tramos[i];\n    if (t === undefined) continue;\n    if (t.hasta > t.desde) {"),
    "aplicar a Y.Text de otra longitud": ("src/editor/yjs.ts",
        "  if (changes.length !== texto.length) {", "  if (false) {"),
    # editor: nodo
    "identificador antes de cargar": ("src/editor/nodo.ts",
        "    aplicarBase64(this.documento, estado);\n    // Después de cargar.\n    this.documento.clientID = idCliente;",
        "    this.documento.clientID = idCliente;\n    aplicarBase64(this.documento, estado);"),
    "sin vigilar el identificador": ("src/editor/nodo.ts",
        "    if (this.documento.clientID !== this.id) {", "    if (false) {"),
    "sin comparar los textos": ("src/editor/nodo.ts",
        "    if (this.cuerpo.toJSON() !== this.autoridad.texto) {", "    if (false) {"),
    "lo remoto también queda pendiente": ("src/editor/nodo.ts",
        "      if (origen === ORIGEN_LOCAL) this.pendientes.push(update);", "      this.pendientes.push(update);"),
    "lo remoto no llega a la autoridad": ("src/editor/nodo.ts",
        "      if (evento.transaction.origin === ORIGEN_LOCAL || this.bloqueo) return;", "      return;"),
    "un fallo al aplicar no bloquea": ("src/editor/nodo.ts",
        "      this.bloquear(bloqueo);\n      throw bloqueo;", "      throw bloqueo;"),
    "aplicarRemoto deja salir el error": ("src/editor/nodo.ts",
        "      Y.applyUpdate(this.documento, update, ORIGEN_REMOTO);\n    } catch (e) {\n",
        "      Y.applyUpdate(this.documento, update, ORIGEN_REMOTO);\n    } catch (e) {\n      throw e;\n"),
    "un oyente roto corta a los demás": ("src/editor/nodo.ts",
        "      try {\n        o(nuevos);\n      } catch (e) {\n        console.error(\"un oyente de un nodo falló:\", e);\n      }",
        "      o(nuevos);"),
    "confirmar no quita nada": ("src/editor/nodo.ts",
        "    this.pendientes.splice(0, cuantos);\n", ""),
    "un lector escribe": ("src/editor/nodo.ts",
        '    if (this.lector) throw new NodoSoloLectura("solo lectura: este editor ya no puede escribir");\n', ""),
    # Reautorizar lo no enviado tras un cambio de época
    "otra época manda lo no enviado tal cual": ("src/editor/nodo.ts",
        "    if (this.pendientes.length > 0 && nuevo !== this.id) {", "    if (false) {"),
    "reautorizar sin lo llegado desde la época": ("src/editor/nodo.ts",
        "    const servidor = [actual, ...this.remotosDesdeLaEpoca];", "    const servidor = [actual];"),
    "lo llegado desde la época no se guarda": ("src/editor/nodo.ts",
        "    if (this.idPorPoner !== undefined) this.remotosDesdeLaEpoca.push(update);\n", ""),
    "reautorizar no trae lo de otros a las pestañas": ("src/editor/nodo.ts",
        "    if (!this.aplicar(actual)) return;", "    if (this.bloqueo) return;"),
    "reautorizar sin lo pendiente": ("src/editor/nodo.ts",
        "      for (const u of this.pendientes) Y.applyUpdate(copia, u, ORIGEN_REMOTO);\n", ""),
    "reautorizar con otro identificador": ("src/editor/nodo.ts",
        "      nuevoDoc.clientID = nuevo;\n", ""),
    "reautorizar deja lo viejo pendiente": ("src/editor/nodo.ts",
        "    this.pendientes.length = 0;\n    this.id = nuevo;", "    this.id = nuevo;"),
    "lo pendiente sale con la época anterior": ("src/editor/nodo.ts",
        "    if (this.idPorPoner !== undefined) return undefined;\n", ""),
    "reautorizar en un solo cambio": ("src/editor/nodo.ts",
        "MAX_UNIDADES_REAUTORIZAR, (f)", "Infinity, (f)"),
    "en partes parte un par sustituto": ("src/editor/yjs.ts",
        "      if (hasta < t.insertar.length && ultima >= 0xd800 && ultima <= 0xdbff) hasta--;\n", ""),
    "en partes sin tope": ("src/editor/yjs.ts",
        "      let hasta = Math.min(desde + maxUnidades, t.insertar.length);",
        "      let hasta = t.insertar.length;"),
    "se reautoriza sobre un estado de antes de la época": ("src/editor/nodo.ts",
        "    if (nuevo === undefined || pedidoCon !== nuevo) {", "    if (nuevo === undefined) {"),
    "lotes sin el tope de MAE": ("src/editor/nodo.ts",
        "    const tope = Math.min(maxBytes, MAX_UPDATE_MAE);", "    const tope = maxBytes;"),
    "la época se lee al llegar el estado": ("src/editor/proveedor.ts",
        "      nodo.reautorizar(r.state, epoca);", "      nodo.reautorizar(r.state, nodo.epocaPorReautorizar);"),
    "una respuesta sin estado lanza": ("src/editor/proveedor.ts",
        'if (typeof r?.state !== "string") throw new ErrorMae(0, "kb/node_fetch sin estado");',
        'if (typeof r!.state !== "string") throw new ErrorMae(0, "kb/node_fetch sin estado");'),
    "el reintento se olvida antes de reautorizar": ("src/editor/proveedor.ts",
        "      nodo.reautorizar(r.state, epoca);\n      this.alDia.add(id);",
        "      this.reintentos.delete(id);\n      nodo.reautorizar(r.state, epoca);\n      this.alDia.add(id);"),
    "un lector con cambios sin mandar dice en línea": ("src/editor/proveedor.ts",
        "filter((n) => n.hayPendiente && !n.bloqueado);", "filter((n) => n.hayPendiente && !n.bloqueado && !n.soloLectura);"),
    "confirmar no pasa a la época nueva": ("src/editor/nodo.ts",
        "    if (this.pendientes.length === 0 && this.idPorPoner !== undefined) {\n      this.cambiarIdCliente(this.idPorPoner);\n    }\n",
        ""),
    "lotes sin límite": ("src/editor/nodo.ts",
        "      if (bytes + u.length > tope) break;\n", ""),
    "un cambio demasiado grande se reintenta": ("src/editor/nodo.ts",
        "    if (primero.length > MAX_UPDATE_MAE) {", "    if (false) {"),
    # editor: proveedor
    "sin pedir la presencia": ("src/editor/proveedor.ts",
        '      await this.pedir("notifications/subscribe", { types: ["sync_update", "awareness_update"] });\n',
        ""),
    "el CRLF corta dos veces": ("src/editor/presencia.ts",
        '  return !(c === "\\r" && texto[i + 1] === "\\n");', "  return true;"),
    "columna en unidades UTF-16": ("src/editor/presencia.ts",
        "  if (u < 0x800) return { bytes: 2, unidades: 1 };", "  if (u < 0x800) return { bytes: 1, unidades: 1 };"),
    "fila de más va al principio": ("src/editor/presencia.ts",
        "    if (i >= texto.length) return texto.length;", "    if (i >= texto.length) return 0;"),
    "presencia sin validar": ("src/editor/presencia.ts",
        "  if (!natural(cliente) || typeof nombre !== \"string\" || !natural(fila) || !natural(columna)) {",
        "  if (false) {"),
    "cursor sin ritmo": ("src/editor/despacho.ts",
        "    const espera = Math.max(0, this.ultimoAviso + this.tiempos.minimo - Date.now());",
        "    const espera = 0;"),
    "cursor sin repetir": ("src/editor/despacho.ts",
        "    }, this.tiempos.repetir);", "    }, 2 ** 31 - 1);"),
    "presencia sin caducar": ("src/editor/despacho.ts",
        "    const fin = setTimeout(() => {\n      this.quitarPresente(id, p.cliente);",
        "    const fin = setTimeout(() => {\n      return;\n      this.quitarPresente(id, p.cliente);"),
    "cursor atrasado sin llevar": ("src/editor/despacho.ts",
        "    p = c.changes.mapPos(p);", "    void c;"),
    "abrir sin los presentes": ("src/editor/despacho.ts",
        '      // Los que ya estaban en el nodo.\n      for (const presente of this.presentes.get(id)?.values() ?? []) {',
        '      // Los que ya estaban en el nodo.\n      for (const presente of [] as Presente[]) {'),
    "cerrar sigue repitiendo": ("src/editor/despacho.ts",
        "        this.olvidarCursor(p, m.nodo);\n", ""),
    "el cursor no se mueve con lo aceptado": ("src/editor/despacho.ts",
        '      if (this.miCursor?.nodo === nodo) posiciones.push(this.miCursor);\n',
        ''),
    "el cursor sale con lo pendiente": ("src/editor/despacho.ts",
        "    if (c.nodo.hayPendiente) {\n      this.esperandoAlDia = true;\n      return;\n    }\n", ""),
    "recargar sin los presentes": ("src/editor/despacho.ts",
        "    // Recargar empieza el estado de cero: los cursores de los demás, otra vez.\n", "    return;\n"),
    "oculta no lo quita": ("src/editor/despacho.ts",
        "        if (this.miCursor?.pestana === p) this.olvidarCursor(p, this.miCursor.id);\n", ""),
    "el mismo cursor sale otra vez": ("src/editor/despacho.ts",
        "    if (!repetir && clave === this.ultimoEnviado) return;\n", ""),
    "sin ritmo de entrada": ("src/editor/despacho.ts",
        "    if (espera <= 0 && !e.t) {", "    if (true) {"),
    "sin conexión siguen los demás": ("src/editor/despacho.ts",
        "              this.quitarPresentes();\n", ""),
    "una pestaña sin foco manda el cursor que esperaba": ("src/editor/pestana.ts",
        "  sinFoco(): void {\n    this.cursorPendiente = undefined;", "  sinFoco(): void {"),
    "lo que espera su turno no se mueve": ("src/editor/despacho.ts",
        '        if (e.pendiente?.id === id && e.pendiente.en?.nodo === nodo)\n          posiciones.push(e.pendiente.en);\n',
        ''),
    "los presentes no se mueven con lo aceptado": ("src/editor/despacho.ts",
        "        if (presente.en?.nodo === nodo) posiciones.push(presente.en);\n", ""),
    "al volver no se dice": ("src/editor/proveedor.ts",
        "      for (const id of this.alDia) this.nodoListo(id);\n", ""),
    "traído tras fallar no se dice": ("src/editor/proveedor.ts",
        "      if (this.listo) this.nodoListo(id);\n", ""),
    "la presencia de otra KB pasa": ("src/editor/proveedor.ts",
        '    if (ev?.type !== "awareness_update" || typeof doc !== "string" || !doc.startsWith(prefijo)) {',
        '    if (ev?.type !== "awareness_update" || typeof doc !== "string") {'),
    "presencia de otra versión": ("src/editor/pestana.ts",
        "        if (getSyncedVersion(lienzo.state) !== m.version) return;\n", ""),
    "el mismo cursor otra vez": ("src/editor/pestana.ts",
        "    if (clave === this.ultimoCursor && !forzar) return;\n", ""),
    "los cursores no siguen el texto": ("src/editor/presencia-cm.ts",
        "    if (tr.docChanged) {", "    if (false) {"),
    "época ignorada": ("src/editor/proveedor.ts",
        "    this.idCliente = idClienteKb(this.huella, miembro.epoca);", "    this.idCliente = idClienteKb(this.huella, 0n);"),
    "la colección no se aplica al llegar": ("src/editor/proveedor.ts",
        "    if (nombre === `kbc:${this.op.kb}`) {\n      this.aplicarColeccion(update);",
        "    if (nombre === `kbc:${this.op.kb}`) {\n      void update;"),
    "un nodo quitado sigue": ("src/editor/proveedor.ts",
        "      if (!nodos.has(id)) {\n        nodo.detener(\"retirado\", `el nodo ${id} ya no está en la KB`);\n        continue;\n      }\n",
        ""),
    "el rol no llega a los nodos": ("src/editor/proveedor.ts",
        "      nodo.ponerSoloLectura(this.lector);\n      nodo.cambiarIdCliente(this.idCliente);",
        "      nodo.cambiarIdCliente(this.idCliente);"),
    "la época no llega a los nodos": ("src/editor/proveedor.ts",
        "      nodo.ponerSoloLectura(this.lector);\n      nodo.cambiarIdCliente(this.idCliente);",
        "      nodo.ponerSoloLectura(this.lector);"),
    "dejar de ser miembro no termina": ("src/editor/proveedor.ts",
        "    if (!miembro) {\n      this.terminar(\"esta identidad ya no es miembro de la KB\");\n      return;\n    }",
        "    if (!miembro) return;"),
    "no ser miembro al unirse pasa": ("src/editor/proveedor.ts",
        "      if (typeof union.collection_state !== \"string\") {\n        throw new Error(",
        "      if (false) {\n        throw new Error("),
    "otra identidad al volver pasa": ("src/editor/proveedor.ts",
        "      if (this.huella !== undefined && identidad.huella !== this.huella) {", "      if (false) {"),
    "abrir un nodo que no está se reintenta para siempre": ("src/editor/proveedor.ts",
        "        if (!this.estaEnLaColeccion(id)) {\n          throw new NodoBloqueado(\"retirado\"",
        "        if (false) {\n          throw new NodoBloqueado(\"retirado\""),
    "abrir no reintenta sin conexión": ("src/editor/proveedor.ts",
        "        if (e instanceof SinConexion) continue;", "        if (e instanceof SinConexion) throw e;"),
    "un nodo que no se trae para a todos": ("src/editor/proveedor.ts",
        "      if (!(e instanceof ErrorMae)) throw e;\n      // Si es que ya no está",
        "      throw e;\n      // Si es que ya no está"),
    "un reintento que vence en el saludo se pierde": ("src/editor/proveedor.ts",
        "      const t = setTimeout(() => {\n        void this.esperarListo()",
        "      const t = setTimeout(() => {\n        if (!this.listo) return;\n        void this.esperarListo()"),
    "un nodo que no se trae no se reintenta": ("src/editor/proveedor.ts",
        "      const t = setTimeout(() => {\n        void this.esperarListo()",
        "      const t = setTimeout(() => {\n        return;\n        void this.esperarListo()"),
    "al volver no trae lo de otros": ("src/editor/proveedor.ts",
        "      nodo.reautorizar(r.state, epoca);\n      this.alDia.add(id);", "      this.alDia.add(id);"),
    "al volver no reautoriza": ("src/editor/proveedor.ts",
        "      nodo.reautorizar(r.state, epoca);\n      this.alDia.add(id);",
        "      nodo.aplicarRemoto(r.state);\n      this.alDia.add(id);"),
    "la época no reautoriza al llegar": ("src/editor/proveedor.ts",
        "    for (const [id, nodo] of this.nodos) if (nodo.porReautorizar) this.mandar(id);\n", ""),
    "manda sin reautorizar": ("src/editor/proveedor.ts",
        "    if (nodo.porReautorizar) {\n      this.reautorizar(nodoId);\n      return;\n    }\n", ""),
    "un lector manda lo que tenía": ("src/editor/proveedor.ts",
        "    if (nodo.soloLectura) return;\n", ""),
    "reautorizar mientras se reintenta traerlo": ("src/editor/proveedor.ts",
        "    if (this.reintentos.has(nodoId)) return;\n", ""),
    "reautorizar no ocupa el nodo": ("src/editor/proveedor.ts",
        "    if (this.reintentos.has(nodoId)) return;\n    this.enVuelo.add(nodoId);\n",
        "    if (this.reintentos.has(nodoId)) return;\n"),
    "un rechazo con otra época para el nodo": ("src/editor/proveedor.ts",
        "    if (!nodo || nodo.bloqueado || nodo.porReautorizar) return;", "    if (!nodo || nodo.bloqueado) return;"),
    "manda sin haber traído el nodo": ("src/editor/proveedor.ts",
        "      !this.alDia.has(nodoId) ||\n", ""),
    "varios cambios en vuelo a la vez": ("src/editor/proveedor.ts",
        "      this.enVuelo.has(nodoId)\n    ) {", "      false\n    ) {"),
    "un nodo parado da lo que tenía": ("src/editor/nodo.ts",
        "    if (this.bloqueo) return undefined;\n    if (this.idPorPoner", "    if (this.idPorPoner"),
    "un nodo quitado mientras se abre se abre": ("src/editor/proveedor.ts",
        "        if (estaba && !this.estaEnLaColeccion(id)) {", "        if (false) {"),
    "abrir se reintenta para siempre": ("src/editor/proveedor.ts",
        "        if (intento >= MAX_INTENTOS_ABRIR) {", "        if (false) {"),
    "abrir siendo lector no pone solo lectura": ("src/editor/proveedor.ts",
        "        nodo.ponerSoloLectura(this.lector);\n        this.nodos.set(id, nodo);", "        this.nodos.set(id, nodo);"),
    "un nodo parado se queda en el proveedor": ("src/editor/proveedor.ts",
        "    if (e.motivo !== \"detenido\" && this.nodos.get(id) === nodo) {",
        "    if (false) {"),
    "un error de MAE en el saludo termina": ("src/editor/proveedor.ts",
        "      if (e instanceof ErrorMae) {\n        this.perdida(c, e.message);", "      if (false) {\n        this.perdida(c, e.message);"),
    "tras un rechazo, un fallo al mirar para el nodo": ("src/editor/proveedor.ts",
        "      if (e instanceof ErrorMae && c !== undefined) {", "      if (false) {"),
    "mientras se mira la colección sale otra vez": ("src/editor/proveedor.ts",
        "        // Mientras se mira la colección, el nodo sigue ocupado: nada sale otra vez.\n",
        "        this.enVuelo.delete(nodoId);\n"),
    "pending tras un rechazo no termina": ("src/editor/proveedor.ts",
        "      else this.terminar(\"esta identidad ya no es miembro de la KB\");", "      else void 0;"),
    "una colección ilegible sigue": ("src/editor/proveedor.ts",
        "    } catch (e) {\n      this.terminar(\n        `la colección de la KB no se pudo leer",
        "    } catch (e) {\n      if (e) return;\n      this.terminar(\n        `la colección de la KB no se pudo leer"),
    "sin retener lo que llega al abrir": ("src/editor/proveedor.ts",
        "    if (retenido) retenido.push(update);\n", ""),
    "no reconecta": ("src/editor/proveedor.ts",
        "    this.temporizador = setTimeout(() => void this.conectar(), this.op.espera(this.intentos));\n", ""),
    "terminar no detiene los nodos": ("src/editor/proveedor.ts",
        "    for (const n of this.nodos.values()) n.detener(\"detenido\", motivo);\n", ""),
    "un bloqueo de un nodo para la sesión": ("src/editor/proveedor.ts",
        "    if (e.motivo === \"identidad\") {\n      this.terminar(e.message);", "    if (true) {\n      this.terminar(e.message);"),
    "otro con la misma identidad no para la sesión": ("src/editor/proveedor.ts",
        "    if (e.motivo === \"identidad\") {\n      this.terminar(e.message);", "    if (false) {\n      this.terminar(e.message);"),
    "un rechazo no mira la colección": ("src/editor/proveedor.ts",
        "      if (typeof union.collection_state === \"string\") this.aplicarColeccion(union.collection_state);",
        "      if (false) this.aplicarColeccion(union.collection_state);"),
    "un rechazo no para el nodo": ("src/editor/proveedor.ts",
        "        // Mientras se mira la colección, el nodo sigue ocupado: nada sale otra vez.\n        void this.rechazado(",
        "        // Mientras se mira la colección, el nodo sigue ocupado: nada sale otra vez.\n        this.enVuelo.delete(nodoId);\n        return;\n        void this.rechazado("),
    "cerrar no rechaza a quien espera": ("src/editor/proveedor.ts",
        "    for (const w of this.esperando.splice(0)) w.mal(motivo);\n", ""),
    "conectar sin plazo": ("src/editor/proveedor.ts",
        "c = await conPlazo(this.op.conectar(), this.op.plazoMs);", "c = await this.op.conectar();"),
    "una conexión que llega tarde se queda": ("src/editor/proveedor.ts",
        "        if (tarde) c.cerrar();\n        else ok(c);", "        ok(c);"),
    "una petición sin respuesta no corta": ("src/editor/proveedor.ts",
        "          mal(new SinConexion(`${method} no contestó a tiempo`));\n          c.cerrar();\n",
        "          mal(new SinConexion(`${method} no contestó a tiempo`));\n"),
    "cerrar mientras conecta saluda igual": ("src/editor/proveedor.ts",
        "    if (this.detenido()) {\n      c.cerrar();\n      return;\n    }\n    this.conexion = c;",
        "    this.conexion = c;"),
    "abrir dos veces trae dos veces": ("src/editor/proveedor.ts",
        "    const ya = this.abriendo.get(id);\n    if (ya) return ya;\n", ""),
    "un oyente del estado roto corta": ("src/editor/proveedor.ts",
        "      console.error(\"un oyente del estado del proveedor falló:\", e);", "      throw e;"),
    "quien llega tarde no recibe el motivo": ("src/editor/proveedor.ts",
        "    this.oyentesEstado.add(oyente);\n    this.llamar(oyente);",
        "    this.oyentesEstado.add(oyente);\n    oyente(this.estadoActual);"),
    "cerrar no dice cerrado": ("src/editor/proveedor.ts",
        "    this.ponerEstado(\"cerrado\");\n", ""),
    # el índice
    "el índice no se pone al día": ("src/editor/proveedor.ts",
        "      this.avisarNodos([...nuevos].map(([id, titulo]) => ({ id, titulo })));\n", ""),
    "el índice a todas las pestañas": ("src/editor/despacho.ts",
        "for (const q of this.pestanas) if (q.indice) this.enviarIndice(q);",
        "for (const q of this.pestanas) this.enviarIndice(q);"),
    "el índice aunque no cambie": ("src/editor/proveedor.ts",
        "      antes?.length === lista.length &&", "      false &&"),
    "pedir el índice después no lo da": ("src/editor/despacho.ts",
        "        p.indice = true;\n        this.enviarIndice(p);\n", "        p.indice = true;\n"),
    "el índice con otro SharedWorker": ("src/editor/indice.ts",
        "  name: nombreTrabajador(parametros),", '  name: nombreTrabajador(parametros) + "-indice",'),
    "puerto del puente sin validar": ("src/editor/parametros.ts",
        '  const puerto = puertoValido(p.get("puente"));', '  const puerto = p.get("puente") ?? PUERTO_POR_OMISION;'),
    "editor sin codificar en la ruta del puente": ("src/editor/parametros.ts",
        "/${encodeURIComponent(editor)}`", "/${editor}`"),
    "nombre del SharedWorker sin codificar": ("src/editor/parametros.ts",
        '.map(encodeURIComponent).join("/")', '.join("/")'),
    "lista de una sesión terminada": ("src/editor/despacho.ts",
        '            if (estado === "bloqueado" || estado === "cerrado") this.listaNodos = undefined;\n', ""),
    "quien pide los nodos tarde no los tiene": ("src/editor/proveedor.ts",
        "    if (this.ultimaLista) {\n      try {\n        oyente(this.ultimaLista);",
        "    if (false) {\n      try {\n        oyente(this.ultimaLista);"),
    # el tope del cuerpo del nodo (ADR-109 D6)
    "sin tope del cuerpo": ("src/editor/autoridad.ts",
        "        if (topeBytes > 0 && despues > topeBytes && despues > bytes) {", "        if (false) {"),
    "el tope rechaza aunque no crezca": ("src/editor/autoridad.ts",
        "despues > topeBytes && despues > bytes) {", "despues > topeBytes) {"),
    "el tope justo no cabe": ("src/editor/autoridad.ts",
        "despues > topeBytes && despues > bytes) {", "despues >= topeBytes && despues > bytes) {"),
    "el tope cuenta unidades": ("src/editor/autoridad.ts",
        "siguiente.length * 3 > topeBytes)) {", "siguiente.length > topeBytes)) {"),
    "el tope rechaza el empujón entero": ("src/editor/autoridad.ts",
        "          tope = new TopeDelNodo(despues, topeBytes, nuevos);\n          break;",
        "          throw new TopeDelNodo(despues, topeBytes, []);"),
    "el nodo no lleva lo aceptado antes del tope": ("src/editor/nodo.ts",
        "      nuevos = e.aceptados;", "      nuevos = [];"),
    "la cuenta no sigue los cambios de MAE": ("src/editor/autoridad.ts",
        "    if (this.bytes !== undefined) this.bytes += delta;\n", ""),
    "la cuenta se para por debajo del umbral": ("src/editor/autoridad.ts",
        "      if (bytes !== undefined || (topeBytes > 0 && siguiente.length * 3 > topeBytes)) {",
        "      if (topeBytes > 0 && siguiente.length * 3 > topeBytes) {"),
    "la cuenta no resta lo borrado": ("src/editor/autoridad.ts",
        "    if (hasta > desde) d -= bytesUtf8(antes.slice(desde, hasta));\n", ""),
    "recargar manda el cursor al principio": ("src/editor/pestana.ts",
        "          selection: { anchor: poner(anchor), head: poner(head) },\n", ""),
    "lo aceptado antes del tope no se anuncia": ("src/editor/despacho.ts",
        "        nodo.anunciar(e.aceptados);\n", ""),
    "lo aceptado se anuncia antes del rechazo": ("src/editor/despacho.ts",
        '        this.enviar(p, { t: "rechazado", nodo: id, motivo: "tope", mensaje, aceptados });\n        this.recargar(p, id, nodo);\n        nodo.anunciar(e.aceptados);',
        '        nodo.anunciar(e.aceptados);\n        this.enviar(p, { t: "rechazado", nodo: id, motivo: "tope", mensaje, aceptados });\n        this.recargar(p, id, nodo);'),
    "el cursor no se lleva atrás por encima de lo rechazado": ("src/editor/pestana.ts",
        "atras ? atras.invertedDesc.mapPos(pos, 1) : pos", "pos"),
    "lo borrado que vuelve, detrás del cursor": ("src/editor/pestana.ts",
        "atras.invertedDesc.mapPos(pos, 1)", "atras.invertedDesc.mapPos(pos, -1)"),
    "el rechazo por el tope se queda para la siguiente recarga": ("src/editor/pestana.ts",
        "        this.rechazoTope = undefined;\n", ""),
    "una recarga sin nada perdido lo dice": ("src/editor/pestana.ts",
        "        if (perdidos.length > 0) {", "        if (perdidos.length >= 0) {"),
    "el cursor se lleva atrás también por encima de lo aceptado": ("src/editor/pestana.ts",
        "sendableUpdates(lienzo.state).slice(tope?.aceptados ?? 0)", "sendableUpdates(lienzo.state)"),
    "el trabajador no dice cuánto se aceptó": ("src/editor/despacho.ts",
        "const aceptados = e.aceptados.length;", "const aceptados = 0;"),
    "recargar sin ajustarse al largo del texto nuevo": ("src/editor/pestana.ts",
        "const p = Math.min(atras ? atras.invertedDesc.mapPos(pos, 1) : pos, doc.length);",
        "const p = atras ? atras.invertedDesc.mapPos(pos, 1) : pos;"),
    "el cursor entre las mitades de un carácter": ("src/editor/pestana.ts",
        "baja <= 0xdfff ? p - 1 : p;", "baja <= 0xdfff ? p : p;"),
    "el nodo no pasa el tope": ("src/editor/nodo.ts",
        "this.autoridad.empujar(version, cambios, this.topeBytes)", "this.autoridad.empujar(version, cambios)"),
    "el tope como un rechazo cualquiera": ("src/editor/despacho.ts",
        "      if (e instanceof TopeDelNodo) {", "      if (false) {"),
    "recargar sin decir el tope": ("src/editor/pestana.ts",
        '        if (m.motivo === "tope") this.rechazoTope = { mensaje: m.mensaje, aceptados: m.aceptados };\n', ""),
    "quota_exceeded como un rechazo cualquiera": ("src/editor/proveedor.ts",
        '        if (e instanceof ErrorMae && e.tipo === "quota_exceeded") {', "        if (false) {"),
    "el error sin sus datos": ("src/editor/proveedor.ts",
        "            datosDeError(error.data),\n          ),", "          ),"),
    # editor: conexión
    "la conexión pasa lo que no es un objeto": ("src/editor/conexion.ts",
        "      if (typeof m !== \"object\" || m === null || Array.isArray(m)) return;", "      if (m === null) return;"),
    "cierre con un código que el navegador rechaza": ("src/editor/conexion.ts",
        'ws.close(4003, "solo mensajes de texto");', 'ws.close(1003, "solo mensajes de texto");'),
    "la conexión avisa dos veces": ("src/editor/conexion.ts",
        "      if (cerrada) return;\n      cerrada = true;\n", ""),
    # editor: pestañas y SharedWorker
    "el despacho no reparte a las pestañas": ("src/editor/despacho.ts",
        "    return [...this.pestanas].filter((q) => q.nodos.get(id)?.nodo === nodo);", "    return [];"),
    "abrir no suscribe el nodo": ("src/editor/despacho.ts",
        "      this.suscribir(id, nodo);\n", ""),
    "el modo no llega a las pestañas": ("src/editor/despacho.ts",
        '      for (const q of this.conNodo(id, nodo)) this.enviar(q, { t: "modo", nodo: id, modo });\n', ""),
    "un cambio que no vale no recarga": ("src/editor/despacho.ts",
        '      this.enviar(p, { t: "rechazado", nodo: id, motivo: "invalido", mensaje });\n      this.recargar(p, id, nodo);\n',
        '      this.enviar(p, { t: "rechazado", nodo: id, motivo: "invalido", mensaje });\n'),
    "lo rechazado por el modo se recarga": ("src/editor/despacho.ts",
        "      if (e instanceof NodoSoloLectura || e instanceof NodoBloqueado) {", "      if (false) {"),
    "una pestaña rechazada sigue atendida": ("src/editor/despacho.ts",
        '    if (p.rechazada !== undefined && m.t !== "adios") {', "    if (false) {"),
    "un nodo cerrado mientras se abre se da": ("src/editor/despacho.ts",
        "      if (!p.abriendo.delete(id) || !this.pestanas.has(p)) return;", "      p.abriendo.delete(id);"),
    "el registro sin tope": ("src/editor/despacho.ts",
        "    if (a.version - a.versionMinima > this.maxCambios) a.recortar(a.version - this.maxCambios);\n", ""),
    "el mismo clientID tras recargar": ("src/editor/pestana.ts",
        "clientID: `${this.idPestana}.${String(this.inicios++)}`", "clientID: this.idPestana"),
    "recargar no libera el envío": ("src/editor/pestana.ts",
        "        const perdidos = sendableUpdates(lienzo.state).slice(tope?.aceptados ?? 0);\n        this.enVuelo = false;\n",
        "        const perdidos = sendableUpdates(lienzo.state).slice(tope?.aceptados ?? 0);\n"),
    "un rechazo no libera el envío": ("src/editor/pestana.ts",
        "        // \"tope\": detrás llega \"recargar\", que lo dice (con el motivo, si es el tope).\n        this.enVuelo = false;\n",
        "        // \"tope\": detrás llega \"recargar\", que lo dice (con el motivo, si es el tope).\n"),
    "el modo no reenvía lo guardado": ("src/editor/pestana.ts",
        "          this.trasCambio();\n          this.mandarTitulo();\n", "          this.mandarTitulo();\n"),
    "cualquier cambio libera el envío": ("src/editor/pestana.ts",
        "          if (nuevos.some((c) => c.clientID === mio)) this.enVuelo = false;", "          this.enVuelo = false;"),
    "recargar no avisa de lo perdido": ("src/editor/pestana.ts",
        "        if (perdidos.length > 0) {", "        if (false) {"),
    "lo que llega antes de ligar se pierde": ("src/editor/pestana.ts",
        "      this.antesDeLigar.push(m);\n      return;", "      return;"),
    "abrir dos veces a la vez se deja": ("src/editor/pestana.ts",
        "    if (this.esperando.has(id) || this.nodos.has(id)) {", "    if (false) {"),
    "un mensaje que no cuadra atasca la pestaña": ("src/editor/pestana.ts",
        "          nodo?.pedirRecarga();\n", ""),
    "el despacho no recorta": ("src/editor/despacho.ts",
        "      nodo.autoridad.recortar(minima);\n", ""),
    "el despacho recorta hasta la pestaña más adelantada": ("src/editor/despacho.ts",
        "    const minima = Math.min(...versiones);", "    const minima = Math.max(...versiones);"),
    "otra configuración vale": ("src/editor/despacho.ts",
        "          this.config.editor !== config.editor ||\n          this.config.kb !== config.kb ||\n          this.config.url !== config.url",
        "          false"),
    "la pestaña parte por \\r": ("src/editor/pestana.ts",
        '        EditorState.lineSeparator.of("\\n"),\n', ""),
    "la pestaña manda varias veces en vuelo": ("src/editor/pestana.ts",
        "    if (!s || this.enVuelo || this.bloqueado) return;", "    if (!s || this.bloqueado) return;"),
    "la pestaña aplica cambios con un hueco": ("src/editor/pestana.ts",
        "        if (m.desde > sinc) {", "        if (false) {"),
    "la pestaña no dice lo que vio": ("src/editor/pestana.ts",
        '          this.enviar({ t: "visto", nodo: this.id, version: getSyncedVersion(lienzo.state) });\n', ""),
    "recargar no reinicia la pestaña": ("src/editor/pestana.ts",
        "        lienzo.setState(this.estadoInicial(m.texto, m.version));\n", ""),
    "el modo no deja la pestaña de solo lectura": ("src/editor/pestana.ts",
        "          effects: this.soloLectura.reconfigure(EditorState.readOnly.of(this.bloqueado)),\n", ""),
    "la vista no manda lo escrito": ("src/editor/vista.ts",
        "      if (trs.some((tr) => tr.docChanged)) nodo.trasCambio();", "      void trs;"),
    "el resaltado no sigue lo escrito": ("src/editor/resaltado-cm.ts",
        "const movidas = cambios ? nuevas.map(cambios) : nuevas;", "const movidas = nuevas;"),
    "las peticiones no mueven lo que llega": ("src/editor/resaltado-cm.ts",
        "        this.poner(resultado, c);", "        this.poner(resultado, ChangeSet.empty(c.newLength));"),
    "el resaltado no acumula lo escrito": ("src/editor/resaltado-cm.ts",
        "    if (this.desdeLaPeticion) this.desdeLaPeticion = this.desdeLaPeticion.compose(cambios);\n", ""),
    "el resaltado pide varias a la vez": ("src/editor/resaltado-cm.ts",
        "    if (this.pidiendo || !this.sucio || !this.vivo) return;", "    if (!this.sucio || !this.vivo) return;"),
    "el resaltado destruido sigue poniendo": ("src/editor/resaltado-cm.ts",
        "        if (!this.vivo || !c) return;", "        if (!c) return;"),
    "la vista no pasa sus cambios al resaltado": ("src/editor/resaltado-cm.ts",
        "        this.control.actualizar(u.docChanged, u.changes);", "        void u;"),
    # el formato a la vista en la página del editor (formato-cm.ts, en pruebas/mutar_mae_org.py)
    "la vista sin el formato": ("src/editor/vista.ts",
        "    ...(formato ? [formatoALaVista(formato), atajosFormato] : []),\n", ""),
    "la vista sin los atajos del formato": ("src/editor/vista.ts",
        "[formatoALaVista(formato), atajosFormato]", "[formatoALaVista(formato)]"),
    "el botón no pone el formato": ("src/editor/pagina.ts",
        "  vista.dispatch({ effects: cambiarModo.of(preferencia.formato) });\n", ""),
    "el botón no dice si está pulsado": ("src/editor/pagina.ts",
        "  pintarBotonFormato();\n  pintarBarra();\n", "  pintarBarra();\n"),
    "el botón no dice el modo recordado": ("src/editor/pagina.ts",
        "pintarBotonFormato();\n\nlet abierto", "\nlet abierto"),
    "el botón no recuerda el modo": ("src/editor/pagina.ts",
        "  guardarModo(almacenLocal(), preferencia.formato);\n", ""),
    "la página no lee el modo recordado": ("src/editor/pagina.ts",
        "formato: leerModo(almacenLocal())", "formato: true"),
    "el estado nuevo no toma el modo": ("src/editor/pagina.ts",
        "inicial: () => preferencia.formato", "inicial: () => false"),
    "la página no da el formato": ("src/editor/pagina.ts",
        "formatear: (t) => maeOrg.formato(t)", "formatear: () => Promise.resolve([])"),
    "el botón no se habilita": ("src/editor/pagina.ts",
        "botonFormato.disabled = false;", "void botonFormato;"),
    "los encabezados de nivel 1 sin tamaño": ("src/editor/estilos.css",
        ".cm-fmt-titulo-1 {\n  font-size: 1.6em;\n}", ".cm-fmt-titulo-1 {\n}"),
    "los encabezados de nivel 2 sin tamaño": ("src/editor/estilos.css",
        ".cm-fmt-titulo-2 {\n  font-size: 1.4em;\n}", ".cm-fmt-titulo-2 {\n}"),
    # los campos tipados: el título (ADR-0016)
    'título: borra y escribe entero en vez de la diferencia mínima': ('src/editor/nodo.ts',
        '      cambio = cambioSobre(base, valor, actual);',
        '      cambio = ChangeSet.of({ from: 0, to: actual.length, insert: aplicarACadena(actual, cambioSobre(base, valor, actual)) }, actual.length, "\\n");'),
    'diferencia: siempre un solo tramo (sin Myers)': ('src/editor/campos.ts',
        'if (ca.length + cb.length > MAX_COMPARAR) {', 'if (ca.length + cb.length >= 0) {'),
    'diferencia: el tope de Myers, uno antes': ('src/editor/campos.ts',
        'if (ca.length + cb.length > MAX_COMPARAR) {', 'if (ca.length + cb.length >= MAX_COMPARAR) {'),
    'diferencia: parte el par sustituto por delante': ('src/editor/campos.ts',
        '  if (ini > 0 && esAlta(a.charCodeAt(ini - 1))) ini--;\n', ''),
    'diferencia: parte el par sustituto por detrás': ('src/editor/campos.ts',
        '  if (fin > 0 && esBaja(a.charCodeAt(a.length - fin))) fin--;\n', ''),
    'título: no se lleva por encima de lo de otros': ('src/editor/campos.ts',
        '  return mio.map(diferencia(base, actual));', '  return mio;'),
    'título: sin validar el salto de línea': ('src/editor/campos.ts',
        '  if (SALTO.test(valor)) throw new CampoInvalido("el título', '  if (false) throw new CampoInvalido("el título'),
    'título: sin el tope del nodo': ('src/editor/nodo.ts',
        '    validarTitulo(nuevo, this.topeBytes);', '    validarTitulo(nuevo, 0);'),
    'org-literal: sin poner la línea del título': ('src/editor/campos.ts',
        'if (titulo !== "" && cabecera.get("has_title_line") === false) {', 'if (false) {'),
    'org-literal: pone la línea con un título vacío': ('src/editor/campos.ts',
        'if (titulo !== "" && cabecera.get("has_title_line") === false) {',
        'if (cabecera.get("has_title_line") === false) {'),
    'reautorizar: sin los campos': ('src/editor/nodo.ts',
        '        igualarCampos(copia, nuevoDoc);\n', ''),
    'reautorizar: sin la línea del título': ('src/editor/campos.ts',
        'for (const marca of ["has_title_line", "has_filetags_line"]) {', 'for (const marca of ["has_filetags_line"]) {'),
    'campos: un cambio remoto no avisa': ('src/editor/nodo.ts',
        'if (eventos.some((e) => e.target !== cuerpo)) this.avisarCampos();',
        'if (false) this.avisarCampos();'),
    'campos: un cambio remoto del cuerpo también avisa': ('src/editor/nodo.ts',
        'if (eventos.some((e) => e.target !== cuerpo)) this.avisarCampos();',
        'if (eventos.length > 0) this.avisarCampos();'),
    'título: escribirlo no avisa (ni sale a MAE ni a las pestañas)': ('src/editor/nodo.ts',
        '      throw parado;\n    }\n    this.avisarCampos();\n', '      throw parado;\n    }\n'),
    'proveedor: un cambio de campos no se manda': ('src/editor/proveedor.ts',
        '        nodo.alCambiarCampos(() => {\n          this.mandar(id);\n        });\n', ''),
    'despacho: la respuesta sin eco': ('src/editor/despacho.ts',
        '      eco,\n', ''),
    'despacho: los campos también a quien pidió el cambio': ('src/editor/despacho.ts',
        'if (q !== this.pidiendoCampo) this.enviar(q, { t: "campos", nodo: id, campos });',
        'this.enviar(q, { t: "campos", nodo: id, campos });'),
    'pestaña: más de un cambio del título en vuelo': ('src/editor/pestana.ts',
        'if (this.tituloEnVuelo !== undefined || this.bloqueado) return;', 'if (this.bloqueado) return;'),
    'pestaña: lo escrito durante el vuelo se pierde': ('src/editor/pestana.ts',
        '        this.tituloLocal = sobre(enVuelo.valor);', '        this.tituloLocal = servidor;'),
    'pestaña: lo que llega con uno en vuelo pisa lo escrito': ('src/editor/pestana.ts',
        '    } else if (this.tituloEnVuelo === undefined) {', '    } else {'),
    'pestaña: los campos esperan al lienzo': ('src/editor/pestana.ts',
        '    if (m.t === "campos") {', '    if (false) {'),
    'pestaña: lo rechazado por el modo se pierde': ('src/editor/pestana.ts',
        '        this.tituloLocal = sobre(enVuelo.base);', '        this.tituloLocal = servidor;'),
    'pestaña: manda el título en solo lectura': ('src/editor/pestana.ts',
        'if (this.tituloEnVuelo !== undefined || this.bloqueado) return;', 'if (this.tituloEnVuelo !== undefined) return;'),
    'pestaña: al volver a poder escribir no sale el título': ('src/editor/pestana.ts',
        '          this.trasCambio();\n          this.mandarTitulo();\n', '          this.trasCambio();\n'),
    'pestaña: lo que llega pisa lo suyo que espera': ('src/editor/pestana.ts',
        '      this.tituloLocal = sobre(servidorAntes);', '      this.tituloLocal = servidor;'),
    'despacho: lo que no se escribirá nunca, como si fuera el modo': ('src/editor/despacho.ts',
        '        error = { motivo: "invalido", mensaje };', '        error = { motivo: "modo", mensaje };'),
    'título: un nodo sin título de texto lanza otra cosa': ('src/editor/nodo.ts',
        '      throw new CampoInvalido(textoDeError(e));', '      throw e;'),
    'campos: leer un nodo sin título de texto lanza': ('src/editor/campos.ts',
        '    titulo: t instanceof Y.Text ? t.toJSON() : "",', '    titulo: (t as Y.Text).toJSON(),'),
    'cabecera: perder el foco no termina la composición': ('src/editor/cabecera.ts',
        '    if (!componiendo) return;\n', '    return;\n'),
    'despacho: el título rechazado por el modo, como si no se fuera a escribir nunca': ('src/editor/despacho.ts',
        '      if (e instanceof NodoBloqueado || e instanceof NodoSoloLectura) {', '      if (false) {'),
    'cabecera: lo que llega mueve el cursor': ('src/editor/cabecera.ts',
        'titulo.setSelectionRange(cambio.mapPos(desde, 1), cambio.mapPos(hasta, 1));',
        'titulo.setSelectionRange(desde, hasta);'),
    'cabecera: pinta mientras se compone': ('src/editor/cabecera.ts',
        '    if (componiendo) return;\n', ''),
    'cabecera: lo escrito, sobre el título de ahora y no sobre lo que se enseñaba': ('src/editor/cabecera.ts',
        '    nodo.editarTitulo(mostrado, titulo.value);', '    nodo.editarTitulo(nodo.titulo, titulo.value);'),
    'cabecera: al terminar de componer no recoge lo compuesto': ('src/editor/cabecera.ts',
        '"compositionend", () => {\n    componiendo = false;\n    recoger();\n', '"compositionend", () => {\n    componiendo = false;\n'),
    'cabecera: escribible en solo lectura': ('src/editor/cabecera.ts',
        '    titulo.readOnly = soloLectura;', '    titulo.readOnly = false;'),
    'página: el título no se pinta al cambiar de rol': ('src/editor/pagina.ts',
        '  pintarBarra();\n  cabecera.pintar();\n  for (const f of fichas) f.pintar();\n};', '  pintarBarra();\n  for (const f of fichas) f.pintar();\n};'),
    'página: el título no sabe si tiene el foco': ('src/editor/pagina.ts',
        '() => document.activeElement === elTitulo);', '() => false);'),
    'comparación de la siembra: sin lo que cambió el editor': ('desarrollo/comparar-exportado.ts',
        'Object.hasOwn(cambios, r) ? cambios[r] : undefined;', 'undefined;'),
    # las etiquetas y los alias (ADR-0016 y su enmienda 1)
    'conjuntos: se leen con repetidos': ('src/editor/campos.ts',
        '  const vistos = new Set<string>();\n  for (const v of a.toArray()) if (typeof v === "string") vistos.add(v);\n  return [...vistos];',
        '  return a.toArray().filter((v): v is string => typeof v === "string");'),
    'conjuntos: poner aunque ya esté': ('src/editor/campos.ts',
        '    if (valores.includes(valor)) return false;\n', ''),
    'conjuntos: quitar solo una aparición': ('src/editor/campos.ts',
        '      a.delete(i, 1);\n      cambio = true;\n', '      a.delete(i, 1);\n      cambio = true;\n      break;\n'),
    'org-literal: sin la línea de las etiquetas': ('src/editor/campos.ts',
        'if (cabecera instanceof Y.Map && cabecera.get("has_filetags_line") === false) {', 'if (false) {'),
    'org-literal: los alias al Y.Array': ('src/editor/campos.ts',
        '  if (c === "alias" && esOrgLiteral(doc)) return cambiarAliasOrg(doc, op, valor, opciones);\n', ''),
    'org-literal: los alias se leen del Y.Array': ('src/editor/campos.ts',
        '  if (c === "alias" && esOrgLiteral(doc)) {\n    const props', '  if (false) {\n    const props'),
    'alias: poner reescribe lo que había': ('src/editor/campos.ts',
        'nuevo = base === "" ? escribirAlias(valor) : `${base} ${escribirAlias(valor)}`;',
        'nuevo = [...alias.map((a) => a.valor), valor].map(escribirAlias).join(" ");'),
    'alias: quitar deja el espacio de delante': ('src/editor/campos.ts',
        '      while (desde > 0 && SEPARADOR.test(nuevo.charAt(desde - 1))) desde--;\n', ''),
    'alias: quitar el primero deja el espacio de detrás': ('src/editor/campos.ts',
        '      if (desde === 0) while (hasta < nuevo.length && SEPARADOR.test(nuevo.charAt(hasta))) hasta++;\n', ''),
    'alias: la clave nueva no va a property_order': ('src/editor/campos.ts',
        '    orden.push([PROPIEDAD_ALIAS]);', '    void 0;'),
    'alias: la clave, otra vez en property_order': ('src/editor/campos.ts',
        'if (orden instanceof Y.Array && !orden.toArray().includes(PROPIEDAD_ALIAS)) {', 'if (orden instanceof Y.Array) {'),
    'alias: sin quitar las comillas al leer': ('src/editor/campos.ts',
        'm[1] === undefined ? m[0] : m[1].replace(/\\\\(.)/gsu, "$1");', 'm[0];'),
    'alias: sin comillas un alias con espacios': ('src/editor/campos.ts',
        'return /[ "\\\\]/u.test(valor) ?', 'return /["\\\\]/u.test(valor) ?'),
    'etiqueta: con espacios vale': ('src/editor/campos.ts',
        'const ETIQUETA = /^[^\\s:]+$/;', 'const ETIQUETA = /^[^:]+$/;'),
    'alias: con un tabulador vale': ('src/editor/campos.ts',
        'const ALIAS = /^[^\\t\\n\\r\\f\\v]+$/u;', 'const ALIAS = /^[^\\n\\r]+$/u;'),
    'reautorizar: los conjuntos sin quitar lo que se quitó': ('src/editor/campos.ts',
        '    for (const v of tiene) if (!quiere.has(v)) cambiarConjunto(hacia, c, "quitar", v);\n', ''),
    'reautorizar: los conjuntos sin poner lo que se puso': ('src/editor/campos.ts',
        '    for (const v of quiere) if (!tiene.has(v)) cambiarConjunto(hacia, c, "poner", v);\n', ''),
    'reautorizar: sin la línea de las etiquetas': ('src/editor/campos.ts',
        'for (const marca of ["has_title_line", "has_filetags_line"]) {', 'for (const marca of ["has_title_line"]) {'),
    'conjuntos: sin el tope del nodo': ('src/editor/nodo.ts',
        '      validarTope(valor, this.topeBytes);', '      validarTope(valor, 0);'),
    'conjuntos: sin validar en el SharedWorker': ('src/editor/nodo.ts',
        '      validarConjunto(c, valor);\n', ''),
    'conjuntos: poner no pone la línea': ('src/editor/nodo.ts',
        'if (hubo && op === "poner") marcarLineaDeConjunto(this.documento, c);', 'if (false) marcarLineaDeConjunto(this.documento, c);'),
    'conjuntos: escribir no avisa': ('src/editor/nodo.ts',
        '      throw roto;\n    }\n    if (cambio) this.avisarCampos();', '      throw roto;\n    }\n    if (false) this.avisarCampos();'),
    'despacho: el conjunto no se escribe': ('src/editor/despacho.ts',
        '          nodo.cambiarConjunto(m.campo, m.op, m.valor);\n', ''),
    'pestaña: más de un conjunto en vuelo': ('src/editor/pestana.ts',
        'if (this.colaEnVuelo || this.bloqueado) return;', 'if (this.bloqueado) return;'),
    'pestaña: manda conjuntos en solo lectura': ('src/editor/pestana.ts',
        'if (this.colaEnVuelo || this.bloqueado) return;', 'if (this.colaEnVuelo) return;'),
    'pestaña: un conjunto rechazado por el modo se pierde': ('src/editor/pestana.ts',
        '    if (error?.motivo === "modo") {', '    if (false) {'),
    'pestaña: lo escrito no sale de la cola': ('src/editor/pestana.ts',
        '      this.cola.shift();\n', ''),
    'pestaña: al volver a poder escribir no salen los conjuntos': ('src/editor/pestana.ts',
        '          this.mandarCola();\n', ''),
    'pestaña: la vista sin lo suyo por escribir': ('src/editor/pestana.ts',
        '      else if (!v.includes(p.valor)) v.push(p.valor);', '      else void 0;'),
    'pestaña: la respuesta de un conjunto no se atiende': ('src/editor/pestana.ts',
        '    if (m.eco === "conjunto" || m.eco === "marca" || m.eco === "propiedad")\n      this.respuestaCola(m.error);\n', ''),
    'pestaña: cambiar un conjunto no repinta': ('src/editor/pestana.ts',
        '    this.mandarCola();\n    this.alCambiarCabecera();', '    this.mandarCola();'),
    'fichas: tras quitar, el foco no va al campo de añadir': ('src/editor/fichas.ts',
        '      (mismo ?? nuevo).focus();', '      mismo?.focus();'),
    'fichas: pintar pierde el foco de la ficha': ('src/editor/fichas.ts',
        '      (mismo ?? nuevo).focus();', '      void mismo;'),
    'fichas: el Intro de Safari que cierra una composición añade': ('src/editor/fichas.ts',
        ' || e.keyCode === 229) return;', ') return;'),
    'alias: un espacio duro separa al leer': ('src/editor/campos.ts',
        '|[^ \\t\\n\\r\\f\\v"]+/gu;', '|[^\\s"]+/gu;'),
    'alias: un espacio duro cuenta como espacio al quitar': ('src/editor/campos.ts',
        'const SEPARADOR = /[ \\t\\n\\r\\f\\v]/u;', 'const SEPARADOR = /\\s/u;'),
    'alias: quitar deja pegados a los de los lados': ('src/editor/campos.ts',
        'nuevo = nuevo.slice(0, desde) + (pegados ? " " : "") + nuevo.slice(hasta);', 'nuevo = nuevo.slice(0, desde) + nuevo.slice(hasta);'),
    'alias: se cambia aunque org-roam no la lea igual': ('src/editor/campos.ts',
        'if (estricto && !aliasLegibles(texto)) {', 'if (false) {'),
    'alias: sin mirar los escapes': ('src/editor/campos.ts',
        '    if (/\\\\[^"\\\\]/u.test(m[1] ?? "")) return false;\n', ''),
    'alias: sin mirar las comillas sin cerrar': ('src/editor/campos.ts',
        "  return !resto.includes('\"');", '  return true;'),
    'alias: la propiedad entera sin tope': ('src/editor/campos.ts',
        'if (tope > 0 && new TextEncoder().encode(nuevo).length > tope) {', 'if (false) {'),
    'conjuntos: lo que no se puede escribir para el nodo': ('src/editor/nodo.ts',
        '      if (e instanceof CampoInvalido) throw e;\n', ''),
    'conjuntos: el tope de la propiedad, sin pasar': ('src/editor/nodo.ts',
        '          tope: this.topeBytes,', '          tope: 0,'),
    'conjuntos: sin la comprobación estricta': ('src/editor/nodo.ts',
        '          estricto: true,', '          estricto: false,'),
    'pestaña: los conjuntos no esperan al modo tras un rechazo': ('src/editor/pestana.ts',
        '  private mandarCola(): void {\n    if (this.esperaModo) return;\n', '  private mandarCola(): void {\n'),
    'pestaña: el título no espera al modo tras un rechazo': ('src/editor/pestana.ts',
        '  private mandarTitulo(): void {\n    if (this.esperaModo) return;\n', '  private mandarTitulo(): void {\n'),
    'pestaña: el modo no libera lo que espera': ('src/editor/pestana.ts',
        '        this.esperaModo = false;\n', ''),
    'fichas: en solo lectura se puede añadir': ('src/editor/fichas.ts',
        '    nuevo.disabled = cerrado;', '    nuevo.disabled = false;'),
    'fichas: en solo lectura se puede quitar': ('src/editor/fichas.ts',
        '        quitar.disabled = cerrado;', '        quitar.disabled = false;'),
    'fichas: sin validar al añadir': ('src/editor/fichas.ts',
        '      validarConjunto(campo, valor);\n', ''),
    'página: las fichas no se pintan al cambiar': ('src/editor/pagina.ts',
        'nodo.alCambiarCabecera = () => {\n  for (const f of fichas) f.pintar();\n};', 'nodo.alCambiarCabecera = () => undefined;'),
    'página: las fichas no se pintan al cambiar de rol': ('src/editor/pagina.ts',
        '  cabecera.pintar();\n  for (const f of fichas) f.pintar();\n};', '  cabecera.pintar();\n};'),
    # el TODO y la prioridad
    'marcas: un texto vacío cuenta como puesto': ('src/editor/campos.ts',
        'return typeof v === "string" && v !== "" ? v : null;', 'return typeof v === "string" ? v : null;'),
    'marcas: quitar no borra la clave': ('src/editor/campos.ts',
        '  if (valor === null) nodo.delete(MARCAS[m]);\n  else nodo.set(MARCAS[m], valor);', '  nodo.set(MARCAS[m], valor ?? "");'),
    'marcas: una clave vacía no se borra al quitar': ('src/editor/campos.ts',
        'if (leerMarca(doc, m) === valor && (valor !== null || !nodo.has(MARCAS[m]))) return false;', 'if (leerMarca(doc, m) === valor) return false;'),
    'marcas: org-literal las acepta': ('src/editor/campos.ts',
        '  if (esOrgLiteral(doc)) {\n    throw new CampoInvalido(\n      `una KB org-literal-v1 no puede llevar', '  if (false) {\n    throw new CampoInvalido(\n      `una KB org-literal-v1 no puede llevar'),
    'marcas: cualquier valor vale': ('src/editor/campos.ts',
        'if (valor !== null && !VALORES_MARCA[m].includes(valor)) {', 'if (false) {'),
    'marcas: los campos no dicen si es org-literal': ('src/editor/campos.ts',
        '    orgLiteral: esOrgLiteral(doc),', '    orgLiteral: false,'),
    'reautorizar: sin las marcas': ('src/editor/campos.ts',
        '    if (leerMarca(hacia, m) !== quiere) ponerMarca(hacia, m, quiere);\n', ''),
    'marcas: sin validar en el SharedWorker': ('src/editor/nodo.ts',
        '    validarMarca(this.documento, m, valor);\n', ''),
    'marcas: el lector escribe': ('src/editor/nodo.ts',
        '    if (this.lector)\n      throw new NodoSoloLectura(`solo lectura: este editor ya no puede cambiar ${MARCAS[m]}`);\n', ''),
    'marcas: escribir no avisa': ('src/editor/nodo.ts',
        '      cambio = this.documento.transact(() => ponerMarca(this.documento, m, valor), ORIGEN_LOCAL);',
        '      this.documento.transact(() => ponerMarca(this.documento, m, valor), ORIGEN_LOCAL);\n      cambio = false;'),
    'despacho: la marca no se escribe': ('src/editor/despacho.ts',
        '          nodo.ponerMarca(m.campo, m.valor);\n', ''),
    'pestaña: la vista sin la marca por escribir': ('src/editor/pestana.ts',
        'for (const p of this.cola) if (p.t === "marca" && p.campo === m) v = p.valor;', 'for (const p of this.cola) void p;'),
    'pestaña: la respuesta de una marca no se atiende': ('src/editor/pestana.ts',
        'm.eco === "conjunto" || m.eco === "marca" || m.eco', 'm.eco === "conjunto" || m.eco'),
    'pestaña: cambiar una marca no repinta': ('src/editor/pestana.ts',
        '      this.marca("todo"),\n      this.marca("prioridad"),\n', ''),
    'pestaña: saber que es org-literal no repinta': ('src/editor/pestana.ts',
        '      this.camposServidor.orgLiteral,\n', ''),
    'marca: en org-literal se enseña': ('src/editor/fichas.ts',
        '    raiz.hidden = nodo.campos.orgLiteral;', '    raiz.hidden = false;'),
    'marca: en solo lectura se puede cambiar': ('src/editor/fichas.ts',
        '    lista.disabled = nodo.modo.soloLectura || nodo.modo.parado !== undefined;', '    lista.disabled = false;'),
    'marca: «sin …» manda un texto vacío': ('src/editor/fichas.ts',
        'nodo.ponerMarca(campo, lista.value === "" ? null : lista.value);', 'nodo.ponerMarca(campo, lista.value);'),
    'marca: un valor de fuera de la lista se ve como «sin …»': ('src/editor/fichas.ts',
        '      lista.append(ajena);\n', ''),
    # las propiedades
    'propiedades: lo que no es texto cuenta': ('src/editor/campos.ts',
        '    if (typeof v === "string") valores.set(k, v);', '    valores.set(k, String(v));'),
    'propiedades: org-literal sin el orden de property_order': ('src/editor/campos.ts',
        '  if (org) {\n    for (const k of ordenDe(doc)?.toArray() ?? []) {', '  if (false) {\n    for (const k of ordenDe(doc)?.toArray() ?? []) {'),
    'propiedades: el orden repite una clave dos veces': ('src/editor/campos.ts',
        'if (typeof k === "string" && valores.has(k) && !claves.includes(k)) claves.push(k);', 'if (typeof k === "string" && valores.has(k)) claves.push(k);'),
    'propiedades: el orden enseña una que no está': ('src/editor/campos.ts',
        'if (typeof k === "string" && valores.has(k) && !claves.includes(k)) claves.push(k);', 'if (typeof k === "string" && !claves.includes(k)) claves.push(k);'),
    'propiedades: sin ordenar las demás': ('src/editor/campos.ts',
        '  for (const k of [...valores.keys()].sort()) if (!claves.includes(k)) claves.push(k);', '  for (const k of [...valores.keys()]) if (!claves.includes(k)) claves.push(k);'),
    'propiedades: ninguna es de MAE': ('src/editor/campos.ts',
        '    deMae: org && DE_MAE_ORG.includes(clave.toLowerCase()),', '    deMae: false,'),
    'propiedades: de MAE también en una nativa': ('src/editor/campos.ts',
        '    deMae: org && DE_MAE_ORG.includes(clave.toLowerCase()),', '    deMae: DE_MAE_ORG.includes(clave.toLowerCase()),'),
    'propiedades: la clave nativa sin minúsculas': ('src/editor/campos.ts',
        '  return orgLiteral ? clave : clave.toLowerCase();', '  return clave;'),
    'propiedades: el valor con los espacios de los lados': ('src/editor/campos.ts',
        '  return valor.replace(/^[ \\t]+|[ \\t]+$/gu, "");', '  return valor;'),
    'propiedades: el valor sin los tabuladores de los lados': ('src/editor/campos.ts',
        '  return valor.replace(/^[ \\t]+|[ \\t]+$/gu, "");', '  return valor.replace(/^ +| +$/gu, "");'),
    'propiedades: una clave con espacios': ('src/editor/campos.ts',
        'const CLAVE = /^[^\\s:]+$/u;', 'const CLAVE = /^[^:]+$/u;'),
    'propiedades: una clave con «:»': ('src/editor/campos.ts',
        'const CLAVE = /^[^\\s:]+$/u;', 'const CLAVE = /^[^\\s]+$/u;'),
    'propiedades: una clave con «+» al final': ('src/editor/campos.ts',
        '  if (clave.endsWith("+")) {', '  if (false) {'),
    'propiedades: END o PROPERTIES': ('src/editor/campos.ts',
        '  if (k === "end" || k === "properties") {', '  if (false) {'),
    'propiedades: org-literal deja cambiar las de MAE': ('src/editor/campos.ts',
        '  if (orgLiteral && DE_MAE_ORG.includes(k)) {', '  if (false) {'),
    'propiedades: una nativa deja ID, KIND y ALIASES': ('src/editor/campos.ts',
        '  if (!orgLiteral && RESERVADAS_NATIVA.includes(k)) {', '  if (false) {'),
    'propiedades: dos claves que solo difieren en mayúsculas': ('src/editor/campos.ts',
        '  if (otra !== undefined) {', '  if (false) {'),
    'propiedades: un valor de dos líneas': ('src/editor/campos.ts',
        '  if (SALTO.test(valor)) throw new CampoInvalido("un valor es de una sola línea");\n', ''),
    'propiedades: otro espacio en el borde': ('src/editor/campos.ts',
        '  if (/^\\s|\\s$/u.test(v)) {', '  if (false) {'),
    'propiedades: vacío en una nativa': ('src/editor/campos.ts',
        '  if (v === "" && !orgLiteral) {', '  if (false) {'),
    'propiedades: quitar no borra la clave': ('src/editor/campos.ts',
        '      props.delete(clave);\n      cambio = true;', '      cambio = true;'),
    'propiedades: quitar la deja en property_order': ('src/editor/campos.ts',
        '        orden?.delete(i, 1);\n', ''),
    'propiedades: quitar solo la primera vez del orden': ('src/editor/campos.ts',
        '    for (let i = a.length - 1; i >= 0; i--) {\n      if (a[i] === clave) {\n        orden?.delete(i, 1);\n        cambio = true;\n      }\n    }',
        '    const i = a.indexOf(clave);\n    if (i >= 0) {\n      orden?.delete(i, 1);\n      cambio = true;\n    }'),
    'propiedades: lo que ya está así escribe': ('src/editor/campos.ts',
        '  if (props.get(clave) !== valor) {\n    props.set(clave, valor);', '  if (true) {\n    props.set(clave, valor);'),
    'propiedades: una nueva no va a property_order': ('src/editor/campos.ts',
        '    orden.push([clave]);\n', ''),
    'propiedades: cambiar el valor la añade al orden': ('src/editor/campos.ts',
        '  if (orden && nueva && !orden.toArray().includes(clave)) {', '  if (orden && !orden.toArray().includes(clave)) {'),
    'reautorizar: sin quitar las propiedades quitadas': ('src/editor/campos.ts',
        '  for (const k of tiene.keys()) if (!quiere.has(k)) ponerPropiedad(hacia, k, null);\n', ''),
    'reautorizar: sin poner las propiedades': ('src/editor/campos.ts',
        '  for (const [k, v] of quiere) if (tiene.get(k) !== v) ponerPropiedad(hacia, k, v);\n', ''),
    'propiedades: sin validar en el SharedWorker': ('src/editor/nodo.ts',
        '    validarPropiedad(this.documento, claveDada, valorDado);\n', ''),
    'propiedades: el SharedWorker no normaliza la clave': ('src/editor/nodo.ts',
        '    const clave = claveGuardada(claveDada, esOrgLiteral(this.documento));', '    const clave = claveDada;'),
    'propiedades: el SharedWorker no normaliza el valor': ('src/editor/nodo.ts',
        '    const valor = valorDado === null ? null : valorGuardado(valorDado);', '    const valor = valorDado;'),
    'propiedades: sin el tope del nodo': ('src/editor/nodo.ts',
        '    if (valor !== null) validarTope(valor, this.topeBytes);', '    void validarTope;'),
    'propiedades: el lector escribe': ('src/editor/nodo.ts',
        '    if (this.lector)\n      throw new NodoSoloLectura("solo lectura: este editor ya no puede cambiar las propiedades");\n', ''),
    'despacho: la propiedad no se escribe': ('src/editor/despacho.ts',
        '          nodo.ponerPropiedad(m.clave, m.valor);\n', ''),
    'pestaña: la vista sin la propiedad por escribir': ('src/editor/pestana.ts',
        '      if (p.t !== "propiedad") continue;', '      if (p.t) continue;'),
    'pestaña: la vista no quita lo quitado': ('src/editor/pestana.ts',
        '        if (i >= 0) v.splice(i, 1);', '        void i;'),
    'pestaña: la propiedad sin normalizar la clave': ('src/editor/pestana.ts',
        '      clave: claveGuardada(clave, this.camposServidor.orgLiteral),', '      clave,'),
    'pestaña: la respuesta de una propiedad no se atiende': ('src/editor/pestana.ts',
        ' || m.eco === "propiedad"', ''),
    'pestaña: cambiar una propiedad no repinta': ('src/editor/pestana.ts',
        '      this.propiedades(),\n', ''),
    'tabla: lo que cambia otro pisa lo que se escribe': ('src/editor/propiedades.ts',
        '      if (!(f.sucio && activo === f.valor)) {', '      if (true) {'),
    'tabla: con el foco no se ve lo que cambia otro': ('src/editor/propiedades.ts',
        '      if (!(f.sucio && activo === f.valor)) {', '      if (activo !== f.valor) {'),
    'tabla: el valor no sale con Intro': ('src/editor/propiedades.ts',
        '      e.preventDefault();\n      confirmar();', '      e.preventDefault();'),
    'tabla: el valor sale solo con change': ('src/editor/propiedades.ts',
        '      if (fila.sucio) fila.sucio = !poner(p.clave, valor.value, valor);', '      if (fila.sucio && valor.value !== valor.defaultValue) fila.sucio = !poner(p.clave, valor.value, valor);'),
    'tabla: las de MAE se pueden cambiar': ('src/editor/propiedades.ts',
        '      valor.readOnly = true;\n', ''),
    'tabla: las de MAE se pueden quitar': ('src/editor/propiedades.ts',
        '      quitar.hidden = true;\n', ''),
    'tabla: en solo lectura se puede añadir': ('src/editor/propiedades.ts',
        '    claveNueva.disabled = cerrado;', '    claveNueva.disabled = false;'),
    'tabla: en solo lectura se puede cambiar': ('src/editor/propiedades.ts',
        '      if (!p.deMae) f.valor.readOnly = cerrado;', '      void 0;'),
    'tabla: en solo lectura se puede quitar': ('src/editor/propiedades.ts',
        '      f.quitar.disabled = cerrado;', '      f.quitar.disabled = false;'),
    'tabla: sin validar al añadir': ('src/editor/propiedades.ts',
        '      comprobarPropiedad(\n', '      void (\n'),
    'tabla: añadir una que ya está la pisa': ('src/editor/propiedades.ts',
        '    if (nodo.propiedades().some((p) => p.clave === guardada)) {', '    if (false) {'),
    'tabla: tras quitar, el foco no va a la clave nueva': ('src/editor/propiedades.ts',
        '      if (teniaFoco) claveNueva.focus();', '      void teniaFoco;'),
    'tabla: la clave nativa se enseña en minúsculas': ('src/editor/propiedades.ts',
        '(nodo.campos.orgLiteral ? clave : clave.toUpperCase());', '(clave);'),
    'página: sin la tabla de las propiedades': ('src/editor/pagina.ts',
        '  montarPropiedades(document.getElementById("propiedades") as HTMLElement, nodo),\n', ''),
    # siembra
    "semilla sin editor-b": ("desarrollo/semilla.ts",
        '    member: huellaEditor("editor-b"),', '    member: huellaEditor("editor-c"),'),
    # el almacén de lectura
    "el almacén recompone aunque nada cambie": ("src/lector/almacen.ts",
        "      if (alDia) {\n        despues.push(previa);", "      if (false) {\n        despues.push(previa);"),
    "el almacén no mira la versión": ("src/lector/almacen.ts",
        "        previa.version === n.version &&\n", ""),
    "el almacén no mira el compositor": ("src/lector/almacen.ts",
        "        previa.compositor === this.compositor &&\n", ""),
    "el almacén no mira los títulos": ("src/lector/almacen.ts",
        "        !cambioElMapa;", "        true;"),
    "el almacén no ve un nodo que se va": ("src/lector/almacen.ts",
        "      ahora.size !== antes.size ||\n", ""),
    "lo no disponible se pierde del índice": ("src/lector/almacen.ts",
        "        // El demonio no puede leerlo ahora: se queda lo que había, marcado. Nunca se borra por esto.\n        despues.push({",
        "        // El demonio no puede leerlo ahora: se queda lo que había, marcado. Nunca se borra por esto.\n        ({"),
    "un cuerpo truncado se publica": ("src/lector/almacen.ts",
        "    if (nodo.body_truncated)\n", "    if (false)\n"),
    "un error olvida la página de antes": ("src/lector/almacen.ts",
        "        pagina: previa?.pagina ?? false,\n        estado: \"error\",", "        pagina: false,\n        estado: \"error\","),
    "el nombre de página con puntos": ("src/lector/destino-ficheros.ts",
        '.replace(/\\./g, "%2E")', ""),

    # la vista previa del editor
    "la vista previa sin sandbox": ("src/editor/vista-previa.ts",
        '  marco.setAttribute("sandbox", SANDBOX_MARCO);\n', ""),
    "la vista previa sin CSP": ("src/editor/vista-previa.ts",
        '    `<meta http-equiv="Content-Security-Policy" content="${CSP_MARCO}">` +\n', ""),
    "la vista previa sin el mapa de enlaces": ("src/editor/pagina.ts",
        "  vistaPrevia.cambiaronLosEnlaces(mapaDeEnlaces(nodos));\n", ""),
    "la vista previa no pide el índice": ("src/editor/pagina.ts",
        "cliente.pedirIndice();\n", ""),
    "la vista previa no sigue lo escrito": ("src/editor/vista-previa.ts",
        "        if (u.docChanged) alCambiar();\n", ""),
    "la vista previa no ve un estado nuevo": ("src/editor/vista-previa.ts",
        "        // Un estado nuevo (al abrir, o setState al recargar) crea el plugin otra vez: otro texto.\n        alCambiar();\n",
        ""),
    "la vista previa no vuelve a empezar la espera": ("src/editor/vista-previa.ts",
        "    this.pintor.estado({ estado: \"actualizando\" });\n    if (this.plazo !== undefined) this.reloj.quitar(this.plazo);\n",
        "    this.pintor.estado({ estado: \"actualizando\" });\n"),
    "la vista previa compone dos a la vez": ("src/editor/vista-previa.ts",
        "if (this.pidiendo || !this.sucio", "if (!this.sucio"),
    "la vista previa compone mientras se escribe": ("src/editor/vista-previa.ts",
        " || this.plazo !== undefined) return;", ") return;"),
    "la vista previa al día aunque algo cambió": ("src/editor/vista-previa.ts",
        "        if (!this.sucio) {\n          this.pintor.estado({", "        if (true) {\n          this.pintor.estado({"),
    "la vista previa en blanco si mae-org falla": ("src/editor/vista-previa.ts",
        "      .catch((e: unknown) => {\n",
        "      .catch((e: unknown) => {\n        this.pintor.pintar(\"\");\n"),
    "la vista previa dice un fallo viejo": ("src/editor/vista-previa.ts",
        "        if (this.sucio) return;\n        this.pintor.estado({", "        this.pintor.estado({"),
    "la vista previa compone sin el mapa de enlaces": ("src/editor/vista-previa.ts",
        "if (!this.conTexto || !this.conEnlaces) return;", "if (!this.conTexto) return;"),
    "la vista previa compone sin el texto": ("src/editor/vista-previa.ts",
        "if (!this.conTexto || !this.conEnlaces) return;", "if (!this.conEnlaces) return;"),
    "la vista previa lee el texto sin los CR": ("src/editor/pagina.ts",
        'leerTexto: () => creada.vista?.state.sliceDoc() ?? "",',
        'leerTexto: () => creada.vista?.state.sliceDoc().replace(/\\r/g, "") ?? "",'),
    "un enlace javascript: se sigue": ("src/editor/vista-previa.ts",
        'return url.protocol === "http:" || url.protocol === "https:"', "return true"),
    "la vista previa no lo dice si mae-org falla": ("src/editor/vista-previa.ts",
        "          estado: \"error\",", "          estado: \"al-dia\", diagnosticos: [],"),
    "la vista previa no vuelve a componer tras acabar": ("src/editor/vista-previa.ts",
        "        this.pidiendo = false;\n        this.pedir();", "        this.pidiendo = false;"),
    "los avisos de mae-org repetidos": ("src/editor/vista-previa.ts",
        "[...new Set(c.diagnosticos.map((d) => d.kind))]", "c.diagnosticos.map((d) => d.kind)"),
    # los títulos del índice y de la vista previa: los del documento del nodo (kb/query.list)
    "el índice cruzado con la colección": ("src/editor/proveedor.ts",
        "this.avisarNodos([...nuevos].map(",
        "this.avisarNodos([...nuevos].filter(([id]) => this.nodosDeLaColeccion?.has(id) !== false).map("),
    "lo que cambia con un reintento en vuelo no se apunta": ("src/editor/proveedor.ts",
        "(this.pidiendoTitulos || this.fallosTitulos === 0)", "(this.fallosTitulos === 0)"),
    "un cambio de nodos pide la lista aunque la última fallara": ("src/editor/proveedor.ts",
        "(this.pidiendoTitulos || this.fallosTitulos === 0)", "(true)"),
    "lo pedido mientras una lista que falla se pide sin espera": ("src/editor/proveedor.ts",
        "if (otraVez && this.fallosTitulos === 0) void", "if (otraVez) void"),
    "los nodos de la colección se comparan solo por cuántos son": ("src/editor/proveedor.ts",
        "      antes === undefined || antes.size !== nodos.size || [...nodos].some((id) => !antes.has(id));",
        "      antes === undefined || antes.size !== nodos.size;"),
    "cualquier cambio de la colección pide la lista": ("src/editor/proveedor.ts",
        "    const cambiaron =\n      antes === undefined || antes.size !== nodos.size || [...nodos].some((id) => !antes.has(id));",
        "    const cambiaron = antes !== nodos;"),
    "una ráfaga pide la lista una vez por cambio": ("src/editor/proveedor.ts",
        "    if (this.pidiendoTitulos) {\n      this.otraVezTitulos = true;\n      return;\n    }\n", ""),
    "la primera lista no se pide al unirse": ("src/editor/proveedor.ts",
        "      // Los títulos de los nodos (la lista de nodos sale cuando están).\n      void this.refrescarTitulos();\n",
        "\n"),
    "los títulos que no llegan no se dicen": ("src/editor/proveedor.ts",
        "        this.errorTitulos = e instanceof Error ? e.message : String(e);\n", ""),
    "los títulos sin espera creciente": ("src/editor/proveedor.ts",
        "this.op.refrescoTitulosMs * 2 ** Math.min(this.fallosTitulos, 10)", "this.op.refrescoTitulosMs"),
    "una petición de títulos que vence corta la conexión": ("src/editor/proveedor.ts",
        "this.pedir(m, p, false)", "this.pedir(m, p)"),
    "los títulos no se refrescan": ("src/editor/proveedor.ts",
        "          this.relojTitulos = setTimeout(() => {", "          this.relojTitulos = void (() => {"),
    "el título sin recortar": ("src/demonio/lista-kb.ts",
        'n.title.trim() !== "" ? n.title.trim() : n.id', 'n.title !== "" ? n.title : n.id'),
    "lo no disponible toma el título que llega": ("src/demonio/lista-kb.ts",
        "n.unavailable ? (anteriores?.get(n.id) ?? n.id) : tituloDe(n)", "tituloDe(n)"),
    "el título de un nodo que se va no se olvida": ("src/editor/proveedor.ts",
        "      this.titulos = nuevos;\n", "      this.titulos = new Map([...(this.titulos ?? []), ...nuevos]);\n"),
    "un cambio de nodos de la colección no pide la lista": ("src/editor/proveedor.ts",
        "    if (cambiaron && (this.pidiendoTitulos || this.fallosTitulos === 0)) {", "    if (false) {"),
    "lo pedido mientras se traen los títulos se pierde": ("src/editor/proveedor.ts",
        "      this.otraVezTitulos = true;\n", ""),
    "el error del demonio sin sus datos": ("src/demonio/conexion.ts",
        "            datosDeError(error.data),", "            undefined,"),
    "el tipo del error sin comprobar": ("src/demonio/errores.ts",
        'return typeof tipo === "string" ? tipo : undefined;', "return tipo as string | undefined;"),
    "el demonio de mentira lee un after mal formado como ausente": ("pruebas/comun/demonio-falso.ts",
        'if (p["after"] != null && typeof p["after"] !== "string") {', "if (false) {"),
    "el demonio de mentira acepta limit 0": ("pruebas/comun/demonio-falso.ts",
        '!Number.isInteger(p["limit"]) || p["limit"] < 1)', '!Number.isInteger(p["limit"]) || p["limit"] < 0)'),
    "la lista no comprueba el id": ("src/demonio/lista-kb.ts",
        'if (typeof o["id"] !== "string") throw', "if (false) throw"),
    "la lista no comprueba la versión": ("src/demonio/lista-kb.ts",
        "    if (!unavailable && typeof o[\"version\"] !== \"string\") {", "    if (false) {"),
    "el ciclo de la lista no se ve": ("src/demonio/lista-kb.ts",
        "if (vistos.has(pagina.next_after) || pagina.next_after === after)", "if (pagina.next_after === after)"),
    "la lista de la KB sin guarda": ("src/demonio/lista-kb.ts",
        "if (vistos.has(pagina.next_after) || pagina.next_after === after) {", "if (false) {"),

}


def enlazar_entorno(d):
    """Las identidades del entorno de esta copia de trabajo, en `d` (la foto o una copia). En una
    recién hecha aún no existen: se crea el directorio (cerrado, 0700) para que el enlace no quede
    colgando. La siembra corre desde la foto y las suites desde cada copia: las dos lo necesitan."""
    os.makedirs(os.path.join(d, ".cache"), exist_ok=True)
    entorno = os.path.join(RAIZ, ".cache", "entorno")
    os.makedirs(entorno, mode=0o700, exist_ok=True)
    enlace = os.path.join(d, ".cache", "entorno")
    if not os.path.islink(enlace):
        os.symlink(entorno, enlace)


def copia():
    d = base.copia()
    try:
        enlazar_entorno(d)
    except BaseException:
        shutil.rmtree(d, ignore_errors=True)  # una copia a medias no se queda en TMPDIR
        raise
    return d


def demonio(d, orden):
    """`orden`, en la copia `d`, con un demonio de usar y tirar nuevo (scripts/entorno.sh pruebas)."""
    return [os.path.join(d, "scripts", "entorno.sh"), "pruebas", *orden]


# Lo más que puede tardar cada orden de docker al quitar los demonios: va al terminar cada mutante y
# al parar, y un docker colgado no puede colgar la pasada.
PLAZO_DOCKER = 60


class _Colgado(Exception):
    pass


def _docker(args):
    """(lo que escribió, None) o (None, aviso): con plazo, y en su sesión (un Ctrl-C de la terminal
    no la corta a medias). Si no acaba a tiempo, (None, _Colgado(aviso))."""
    orden = " ".join(["docker", *args[:2]])
    try:
        r = subprocess.run(["docker", *args], capture_output=True, text=True, timeout=PLAZO_DOCKER,
                           start_new_session=True)
    except subprocess.TimeoutExpired:
        return None, _Colgado(f"{orden} no acabó en {PLAZO_DOCKER} s")
    except OSError as e:
        return None, f"{orden} no se pudo lanzar ({e})"
    if r.returncode != 0:
        return None, f"{orden} salió con {r.returncode} ({r.stderr.strip()})"
    return r.stdout, None


def quitar_demonios(d, interrumpido=False):
    """Quita los demonios de usar y tirar de la copia `d` que sigan ahí: los de una suite colgada (el
    corredor mata su grupo de procesos con SIGKILL y el envoltorio no puede limpiar) se quedarían, y
    el directorio que los recordaría se va con la copia. Devuelve los avisos de lo que no se pudo
    quitar o no se sabe (no los imprime: corre en los hilos de los mutantes, y se imprimen en el
    principal). Una lista vacía de una orden que acabó bien (salió con 0) vale: corre en su sesión,
    así que un Ctrl-C de la terminal no la corta a medias. Con `interrumpido` (se está parando), si
    una orden no acaba a tiempo no se prueban las demás: con el servicio de Docker colgado, cada una
    serían otros PLAZO_DOCKER segundos que un Ctrl-C no acorta."""
    avisos = []
    prefijo = "mae-web-" + hashlib.sha256(os.path.normpath(d).encode()).hexdigest()[:8] + "-pruebas-"
    for tipo, formato in (("ps -a", "{{.Names}}"), ("network ls", "{{.Name}}"),
                          ("volume ls", "{{.Name}}")):
        # Sin lanzar: va al terminar o al parar, y un fallo de Docker aquí taparía el de verdad.
        salida, aviso = _docker([*tipo.split(), "--format", formato])
        if aviso is not None:
            avisos.append(f"aviso: {aviso}: no se sabe si quedan demonios de pruebas de {d}"
                          f" (míralo con docker {tipo})")
            if interrumpido and isinstance(aviso, _Colgado):
                avisos.append("aviso: Docker no contesta: no se prueba a quitar lo demás de"
                              f" {d} (míralo con docker ps -a, network ls y volume ls)")
                break
            continue
        nombres = [n for n in salida.split() if n.startswith(prefijo)]
        if nombres:
            quitar = {"ps -a": ["rm", "-f"], "network ls": ["network", "rm"],
                      "volume ls": ["volume", "rm"]}[tipo]
            _, aviso = _docker([*quitar, *nombres])
            if aviso is not None:
                avisos.append(f"aviso: no se pudo quitar {nombres}: {aviso}")
                if interrumpido and isinstance(aviso, _Colgado):
                    break
    return avisos


def correr(d, siembra_mutada=False, fichero=None, asesinos=None, *, hilos):
    """(caídas, errores, avisos), como base.correr más los avisos de `quitar_demonios`.

    La siembra de cada demonio es la del árbol sin mutar: si no, un mutante de lo que importa
    (entorno.ts, identidad.ts, conexion.ts…) rompería la siembra antes de las pruebas y saldría ERROR
    en vez de MUERTO. Solo un mutante de la propia siembra siembra con la suya. El entorno es de esta
    llamada, no del proceso: con varios mutantes a la vez, uno no puede cambiar la siembra de otro.
    `hilos`: los de cada Vitest y cada Playwright (base.hilos_por_mutante)."""
    entorno = dict(os.environ, **base.cache_vite(d))
    if siembra_mutada:
        entorno.pop("MAE_WEB_SEMILLA", None)  # la de la copia (entorno.sh toma la de su raíz)
    else:
        entorno["MAE_WEB_SEMILLA"] = os.path.join(base.FOTO or RAIZ, "desarrollo", "semilla.ts")
    try:
        caidas, errores = _correr(d, fichero, asesinos, entorno, hilos)
    except BaseException:
        # Se está parando: no hay resultado que lleve los avisos al hilo principal.
        for aviso in quitar_demonios(d, interrumpido=True):
            print(aviso, flush=True)
        raise
    return caidas, errores, quitar_demonios(d)


def _correr(d, fichero, asesinos, entorno, hilos):
    if asesinos:
        caidas = base.asesinos_primero(d, asesinos, entorno, hilos)
        if caidas:
            return caidas, []
    if fichero:
        caidas = base.relacionadas(d, fichero, entorno, hilos)
        if caidas:
            return caidas, []
    return correr_suites(d, entorno, hilos)


def correr_suites(d, entorno_base, hilos):
    """(suites con pruebas que fallan, suites que no llegaron a correr).

    Basta con una prueba que caiga: cada suite para en el primer fallo (--bail=1, --max-failures=1) y
    las caras van detrás, solo si las de antes no mataron al mutante: las unitarias, las del entorno
    (el demonio de verdad, plazos largos) y las de navegador contra el entorno (el editor en Chromium y
    Firefox, lo único que ve vista.ts y la página). Sin esto, un mutante que cuelga pruebas esperaba el
    plazo de cada una.
    """
    caidas, errores = [], []
    for suite, extra in (("unidad", {}), ("entorno", {"MAE_WEB_ENTORNO": "1"})):
        salida = os.path.join(d, f"vitest-{suite}.json")
        orden = ["npx", "vitest", "run", "--bail=1", base.SIN_CACHE, base.vitest_hilos(hilos),
                 "--reporter=json", "--reporter=verbose", f"--outputFile.json={salida}"]
        if suite == "entorno":
            orden = demonio(d, orden)
        if not base.ejecutar(orden, d, dict(entorno_base, **extra), 300,
                             os.path.join(d, f"{suite}.log")):
            errores.append(f"{suite} (colgada)")
            return caidas, errores
        v = base.leer_json(salida)
        if v is None or v.get("numTotalTests", 0) == 0:
            errores.append(suite)
        elif v.get("numFailedTests", 0) > 0:
            caidas.append(base.caida(suite, base.fallidas_vitest(v)))
            return caidas, errores
        elif not v.get("success", False):
            errores.append(suite)
        elif (menos := base.menos_pruebas(suite, base.pasaron_vitest(v, d))):
            errores.append(menos)
    if errores:
        return caidas, errores
    salida = os.path.join(d, "playwright.json")
    entorno = dict(entorno_base, MAE_WEB_ENTORNO="1", MAE_WEB_PUERTO=str(base.puerto_libre()),
                   PLAYWRIGHT_JSON_OUTPUT_NAME=salida)
    if not base.ejecutar(demonio(d, ["npx", "playwright", "test", "--max-failures=1",
                                     base.playwright_hilos(hilos), "--reporter=json,list"]),
                         d, entorno, 600, os.path.join(d, "navegador.log")):
        errores.append("navegador (colgada)")
        return caidas, errores
    p = base.leer_json(salida)
    estad = (p or {}).get("stats", {})
    if estad.get("unexpected", 0) > 0:
        caidas.append(base.caida("navegador", base.fallidas_playwright(p)))
    elif p is None or p.get("errors"):
        errores.append("navegador")
    elif estad.get("expected", 0) == 0:
        errores.append("navegador")
    elif (menos := base.menos_pruebas("navegador", base.pasaron_playwright(p))):
        errores.append(menos)
    return caidas, errores


REGISTROS = os.path.join(RAIZ, ".cache", "mutantes-registros")


def guardar_registros(d, nombre):
    """Lo que escribieron las suites de una copia que se colgó o no corrió: en .cache, para ver dónde."""
    destino = os.path.join(REGISTROS, nombre.replace("/", "_").replace(" ", "_"))
    os.makedirs(destino, exist_ok=True)
    for f in os.listdir(d):
        if f.endswith(".log"):
            shutil.copy2(os.path.join(d, f), destino)
    return destino


REGISTRO = os.path.join(RAIZ, ".cache", "mutantes-matanzas-demonio.json")


def main(argv):
    try:
        elegidos = base.elegir(argv, M, REGISTRO)
        _, _, modo, trabajos = base.leer_argumentos(argv, M)
    except base.Uso as e:
        print(f"uso: {e}", flush=True)
        return 2
    if not elegidos:
        print(base.final([], 0, len(M), modo), flush=True)
        return 0
    try:
        enlazar_entorno(base.instantanea())
        r = mutar(elegidos, trabajos)
    finally:
        base.quitar_instantanea()
    return base.cerrar(r, len(elegidos), len(M), modo)


def mutar(elegidos, trabajos=1):
    """Corre los mutantes `elegidos`: (los que quedan vivos o con error, por qué la pasada no es
    fiable), o None si la copia sin mutar no pasa."""
    hilos = base.hilos_por_mutante(trabajos)
    d = copia()
    try:
        caidas, errores, avisos = correr(d, hilos=hilos)
        for aviso in avisos:
            print(aviso, flush=True)
        if caidas or errores:
            print(f"registros: {guardar_registros(d, 'sin-mutar')}", flush=True)
    finally:
        shutil.rmtree(d, ignore_errors=True)
    if caidas or errores:
        print(f"la copia sin mutar no pasa (caen: {caidas}; errores: {errores}): ¿está construida "
              "la imagen del demonio (scripts/entorno.sh construir)?", flush=True)
        return None
    k = base.canarios_para(trabajos, len(elegidos))
    print(f"sin mutar: todo pasa ({trabajos} a la vez, {hilos} hilos cada uno; canarios: {k})",
          flush=True)
    return base.ejecutar_mutantes(
        elegidos, M, REGISTRO, copia,
        lambda d, _n, f, a: correr(d, siembra_mutada=f == "desarrollo/semilla.ts", fichero=f,
                                   asesinos=a, hilos=hilos),
        trabajos, al_error=lambda d, n: f"; registros: {guardar_registros(d, n)}", canarios=k)

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
