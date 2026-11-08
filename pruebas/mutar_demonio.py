# SPDX-License-Identifier: GPL-3.0-or-later
"""Mutantes del cliente de mae-daemon (src/demonio/), del puente (desarrollo/puente.ts) y de la
siembra: cada uno quita un mecanismo y alguna prueba tiene que caer (ADR-0013).

Corre las pruebas unitarias y las del entorno (pruebas/entorno/, contra el demonio de verdad), así
que el entorno tiene que estar en marcha: scripts/entorno.sh arrancar. Las copias enlazan
node_modules y .cache/entorno (las identidades). Lo demás, como en pruebas/mutar_mae_org.py: un
mutante solo cuenta como muerto si fallan aserciones; una suite que no corre es un ERROR.

Uso, desde la raíz: python3 pruebas/mutar_demonio.py [nombre-de-mutante ...]
"""
import os
import shutil
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mutar_mae_org as base  # noqa: E402

RAIZ = base.RAIZ

M = {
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
        'for (const b of Buffer.from(huellaMiembro, "utf8")) paso(b);',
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
        "      socket.once(\"secureConnect\", () => {\n        clearTimeout(plazo);\n",
        "      socket.once(\"secureConnect\", () => {\n        clearTimeout(plazo);\n"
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
    "el plazo del saludo sigue corriendo": ("src/demonio/conexion.ts",
        "      socket.once(\"secureConnect\", () => {\n        clearTimeout(plazo);\n",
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
    "directorio de identidades abierto": ("desarrollo/identidades.ts",
        "mkdirSync(DIR_IDENTIDADES, { recursive: true, mode: 0o700 });\nchmodSync(DIR_IDENTIDADES, 0o700);",
        "mkdirSync(DIR_IDENTIDADES, { recursive: true });"),
    "un directorio que ya existía no se cierra": ("desarrollo/identidades.ts",
        "chmodSync(DIR_IDENTIDADES, 0o700);\n", ""),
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
    # siembra
    "semilla sin editor-b": ("desarrollo/semilla.ts",
        '    member: huellaEditor("editor-b"),', '    member: huellaEditor("editor-c"),'),
}


def copia():
    d = base.copia()
    os.makedirs(os.path.join(d, ".cache"), exist_ok=True)
    os.symlink(os.path.join(RAIZ, ".cache", "entorno"), os.path.join(d, ".cache", "entorno"))
    return d


def correr(d):
    """(suites con pruebas que fallan, suites que no llegaron a correr).

    Basta con una prueba que caiga: cada suite para en el primer fallo (--bail=1) y la del entorno,
    la cara (el demonio de verdad, plazos largos), solo corre si las unitarias no lo mataron. Sin
    esto, un mutante que cuelga pruebas esperaba el plazo de cada una, y el de las del entorno.
    """
    caidas, errores = [], []
    for suite, extra in (("unidad", {}), ("entorno", {"MAE_WEB_ENTORNO": "1"})):
        salida = os.path.join(d, f"vitest-{suite}.json")
        subprocess.run(["npx", "vitest", "run", "--bail=1", "--reporter=json",
                        f"--outputFile={salida}"],
                       cwd=d, env=dict(os.environ, **extra), capture_output=True, text=True,
                       timeout=600)
        v = base.leer_json(salida)
        if v is None or v.get("numTotalTests", 0) == 0:
            errores.append(suite)
        elif v.get("numFailedTests", 0) > 0:
            caidas.append(suite)
            break
        elif not v.get("success", False):
            errores.append(suite)
    return caidas, errores


def correr_semilla(d):
    """La siembra solo actúa si la KB no existe: un mutante de la siembra siembra una KB nueva y
    las pruebas del entorno miran esa (MAE_WEB_KB_DEMO)."""
    kb = "demo-mutante-" + os.urandom(4).hex()
    os.environ["MAE_WEB_KB_DEMO"] = kb
    try:
        r = subprocess.run(["node", "desarrollo/semilla.ts"], cwd=d, capture_output=True,
                           text=True, timeout=120)
        if r.returncode != 0:
            return [], ["siembra"]
        return correr(d)
    finally:
        del os.environ["MAE_WEB_KB_DEMO"]


def main(argv):
    elegidos = argv or list(M)
    d = copia()
    caidas, errores = correr(d)
    shutil.rmtree(d)
    if caidas or errores:
        print(f"la copia sin mutar no pasa (caen: {caidas}; errores: {errores}): ¿está el entorno "
              "en marcha (scripts/entorno.sh arrancar)?", flush=True)
        return 1
    print("sin mutar: todo pasa", flush=True)
    malos = []
    for nombre in elegidos:
        fichero, a, b = M[nombre]
        d = copia()
        ruta = os.path.join(d, fichero)
        texto = open(ruta, encoding="utf-8").read()
        if texto.count(a) != 1:
            print(f"FRAGMENTO no único o ausente: {nombre}", flush=True)
            malos.append(nombre)
            shutil.rmtree(d)
            continue
        open(ruta, "w", encoding="utf-8").write(texto.replace(a, b))
        if fichero == "desarrollo/semilla.ts":
            caidas, errores = correr_semilla(d)
        else:
            caidas, errores = correr(d)
        if errores:
            estado = "ERROR"
            malos.append(nombre)
        elif caidas:
            estado = "MUERTO"
        else:
            estado = "VIVO"
            malos.append(nombre)
        detalle = f"caen {', '.join(caidas) or 'ninguna'}"
        if errores:
            detalle += f"; no corren {', '.join(errores)}"
        print(f"{estado:6} {nombre}: {detalle}", flush=True)
        shutil.rmtree(d)
    print("vivos o con error:", malos, flush=True)
    return 1 if malos else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
