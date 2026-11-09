# SPDX-License-Identifier: GPL-3.0-or-later
"""Mutantes del Worker de mae-org y sus módulos (src/mae-org/): cada uno quita un mecanismo y alguna
prueba (unitaria o de navegador) tiene que caer.

ADR-0013: una prueba que no cae cuando se rompe su mecanismo no prueba nada. Cada mutante se aplica
a una copia del repositorio (con node_modules enlazado) y se corren las pruebas unitarias (Vitest) y
las de navegador (Playwright, Chromium y Firefox), cada copia en su propio puerto.

Basta con una prueba que caiga: cada suite para en su primer fallo, y la de navegador solo corre si
las unitarias no mataron al mutante. Un mutante cuenta como muerto solo si alguna prueba *falla* (lo
dicen los informes JSON). Si una
suite no llega a correr (el servidor no arranca, la configuración falla, no hay informe), es un
ERROR, no una muerte: un puerto ocupado no puede pasar por una prueba que cae. Antes de mutar se
comprueba que la copia sin mutar pasa entera.

Sale con 1 si algún mutante sobrevive, si hay un ERROR o si un fragmento ya no está (el código
cambió y la lista de mutantes también tiene que cambiar).

Uso, desde la raíz: python3 pruebas/mutar_mae_org.py [--desde REF] [nombre-de-mutante ...]
TMPDIR decide dónde van las copias.

Para que cueste poco sin probar menos:
- La copia de trabajo se fotografía una vez al empezar, y cada mutante sale de esa foto: lo que cambie
  en la copia de trabajo mientras corre no entra a medias.
- Cada mutante corre primero solo las pruebas unitarias que importan su fichero (`vitest related`);
  si ninguna cae, corren las suites enteras, como siempre. Un mutante solo sale VIVO si pasan todas.
- Una suite en la que pasan menos pruebas que sin mutar es un ERROR, no un VIVO: alguna no corrió (o
  se saltó).
- Sin la caché de módulos de Vitest en disco: cada copia tiene su ruta, así que no se reaprovechaba y
  solo crecía.
- Varios mutantes a la vez (--trabajos N, o MAE_WEB_MUTANTES_TRABAJOS; por omisión 8:
  con nice y un tope de memoria, ver docs/contribuir.org). Cada uno en su
  copia, con sus puertos.
- Primero el fichero de prueba que lo mató la última vez (el registro), después los que importan su
  fichero, después las suites enteras.
- Con --desde REF, solo los mutantes de lo que cambió desde REF (ver `elegir`): para ir rápido
  mientras se trabaja. Antes de cada pull request, la pasada entera (docs/contribuir.org).
"""
import json
import os
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
import shutil
import signal
import socket
import subprocess
import sys
import tempfile

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# nombre: (fichero, fragmento original, sustituto)
M = {
    # carga y huella
    "huella sin comprobar": ("src/mae-org/cargar.ts",
        "if (huella !== WASM_SHA256) {", "if (false) {"),
    "huella fijada distinta": ("src/mae-org/huella.ts",
        '"cc1b6cb4', '"0c1b6cb4'),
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
    "el mapa de enlaces sin título": ("src/mae-org/enlaces.ts",
        "{ href: hrefNodo(n.id), title: n.titulo }", "{ href: hrefNodo(n.id) }"),
    # el marco de la vista previa del editor (src/editor/vista-previa.ts), en el navegador
    "el marco pierde lo pintado antes de cargar": ("src/editor/vista-previa.ts",
        '    doc.addEventListener("click", llevar, true);\n    escribir();\n',
        '    doc.addEventListener("click", llevar, true);\n'),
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
        'if (d?.tipo === "dentro") doc.getElementById(d.id)?.scrollIntoView();', 'if (d?.tipo === "dentro") void 0;'),
    "los enlaces SVG no se llevan": ("src/editor/vista-previa.ts",
        ' ?? n.getAttributeNS?.(XLINK, "href")', ""),
    "el marco escribe donde se fue": ("src/editor/vista-previa.ts",
        'return doc?.URL === "about:srcdoc" ? doc : undefined;', "return doc ?? undefined;"),
    "el marco no vuelve a su documento": ("src/editor/vista-previa.ts",
        "      marco.srcdoc = documentoVistaPrevia();\n      return;", "      return;"),
    "la CSP del marco deja cambiar la base": ("src/editor/vista-previa.ts",
        " base-uri 'none'", ""),
    "el espacio antes de # no se quita": ("src/editor/vista-previa.ts",
        "const href = enlace?.trim();", "const href = enlace;"),
    "el marco escribe sin cuerpo": ("src/editor/vista-previa.ts",
        "if (cuerpo && ultimo !== undefined) cuerpo.innerHTML", "if (ultimo !== undefined) cuerpo.innerHTML"),
    "solo los <a> y <area> se llevan": ("src/editor/vista-previa.ts",
        "    if (n.nodeType !== 1) continue;\n", '    if (n.nodeType !== 1 || (n.localName !== "a" && n.localName !== "area")) continue;\n'),
    "el sandbox del marco deja ejecutar": ("src/editor/vista-previa.ts",
        'export const SANDBOX_MARCO = "allow-same-origin', 'export const SANDBOX_MARCO = "allow-scripts allow-same-origin'),
}


# Sin caché de módulos en disco (ver arriba): va detrás del subcomando de Vitest.
SIN_CACHE = "--fsModuleCache=false"

# La foto de la copia de trabajo de la que salen las copias (la hace `instantanea`).
FOTO = None

# Cuántas pruebas corre cada suite sin mutar: una copia mutada que pasa con menos no probó lo mismo.
LINEA_BASE = {}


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


def instantanea():
    """Fotografía la copia de trabajo una vez: cada mutante sale de aquí, no de la copia viva."""
    global FOTO
    d = tempfile.mkdtemp(prefix="foto-", dir=os.environ.get("TMPDIR"))
    FOTO = d  # antes de copiar: si algo falla a medias, quitar_instantanea la borra igual
    for rel in ficheros():
        destino = os.path.join(d, rel)
        os.makedirs(os.path.dirname(destino), exist_ok=True)
        shutil.copy2(os.path.join(RAIZ, rel), destino, follow_symlinks=False)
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
    shutil.copytree(FOTO, d, symlinks=True, dirs_exist_ok=True,
                    ignore=lambda donde, _: ["node_modules"] if donde == FOTO else [])
    os.symlink(os.path.join(RAIZ, "node_modules"), os.path.join(d, "node_modules"))
    return d


def menos_pruebas(suite, pasaron):
    """Si en la suite `suite` dejó de pasar alguna prueba que sin mutar pasaba, lo que se dice; si no,
    None. `pasaron`: los identificadores de las pruebas que pasaron. Se comparan las pruebas, no su
    número (una que desaparece y otra que aparece dejan el número igual), y las que pasan, no las que
    hay (una saltada tampoco probó nada). Sin mutar, apunta cuáles (la primera vez)."""
    pasaron = set(pasaron)
    base = LINEA_BASE.setdefault(suite, pasaron)
    faltan = sorted(base - pasaron)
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


def asesinos_primero(d, asesinos, entorno):
    """Los ficheros de prueba unitaria que mataron al mutante la última vez, solos: [caída] si alguno
    cae, [] si no (sin decidir nada: siguen las demás). Es lo más barato que suele matarlo."""
    ficheros = [q for q in (asesinos or []) if q.startswith("pruebas/unidad/")
                and q.endswith(".test.ts") and os.path.isfile(os.path.join(d, q))]
    if not ficheros:
        return []
    salida = os.path.join(d, "vitest-asesinos.json")
    if not ejecutar(["npx", "vitest", "run", *ficheros, "--bail=1", SIN_CACHE, "--reporter=json",
                     f"--outputFile={salida}"], d, entorno, 300):
        return []
    v = leer_json(salida)
    if v and v.get("numFailedTests", 0) > 0:
        return [caida("unidad", fallidas_vitest(v))]
    return []


def relacionadas(d, fichero, entorno):
    """Las pruebas unitarias que importan `fichero`, en la copia `d`: [caída] si alguna cae, [] si no
    (o si ninguna lo importa). Un fallo de la propia ejecución no decide nada: siguen las suites."""
    salida = os.path.join(d, "vitest-relacionadas.json")
    if not ejecutar(["npx", "vitest", "related", fichero, "--run", "--bail=1", SIN_CACHE,
                     "--reporter=json", f"--outputFile={salida}"], d, entorno, 300):
        return []
    v = leer_json(salida)
    if v and v.get("numFailedTests", 0) > 0:
        return [caida("unidad", fallidas_vitest(v))]
    return []


def ficheros_que_caen(d):
    """Los ficheros de prueba que cayeron en la copia `d` (de sus informes JSON), relativos a la raíz."""
    fuera = set()
    for nombre in os.listdir(d):
        if nombre.startswith("vitest") and nombre.endswith(".json"):
            for tf in (leer_json(os.path.join(d, nombre)) or {}).get("testResults", []):
                if any(a.get("status") == "failed" for a in tf.get("assertionResults", [])):
                    fuera.add(os.path.relpath(tf.get("name", ""), d))
        elif nombre.startswith("playwright") and nombre.endswith(".json"):
            def recorrer(s):
                for spec in s.get("specs", []):
                    if any(t.get("status") == "unexpected" for t in spec.get("tests", [])):
                        fuera.add("navegador:" + os.path.basename(spec.get("file", "")))
                for sub in s.get("suites", []):
                    recorrer(sub)
            for s in (leer_json(os.path.join(d, nombre)) or {}).get("suites", []):
                recorrer(s)
    return sorted(fuera)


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
    """(nombres pedidos o todos, REF de --desde o None, modo para la última línea, trabajos)."""
    argv = list(argv)
    ref = None
    trabajos = os.environ.get("MAE_WEB_MUTANTES_TRABAJOS", "8")
    if "--trabajos" in argv:
        i = argv.index("--trabajos")
        if i + 1 >= len(argv):
            raise Uso("--trabajos necesita un número")
        trabajos = argv[i + 1]
        del argv[i:i + 2]
    if not trabajos.isdigit() or int(trabajos) < 1:
        raise Uso(f"--trabajos tiene que ser un entero de 1 o más, no {trabajos!r}")
    trabajos = min(int(trabajos), os.cpu_count() or 1)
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


def asesino_vale(q):
    """Un fichero de prueba apuntado como asesino que todavía sirve para decidir: dentro del árbol y
    existente. Uno que ya no está (renombrado o borrado) obliga a correr el mutante."""
    if q.startswith("navegador:"):
        base = q[len("navegador:"):]
        return bool(base) and any(base in fs for _, _, fs in os.walk(os.path.join(RAIZ, "pruebas",
                                                                               "navegador")))
    return (bool(q) and not os.path.isabs(q) and not q.startswith("..")
            and os.path.isfile(os.path.join(RAIZ, q)))


def elegir(argv, mutantes, registro):
    """Los mutantes que se corren: los nombrados, o todos; con --desde REF, solo los de lo que cambió
    desde REF: los de un fichero que cambió, los que mató alguna prueba que cambió (según `registro`,
    lo que mató cada uno la última vez), y los que no tienen un registro que sirva (ninguno, vacío, o
    con un asesino que ya no está). Si cambió algo común (`es_global`), todos. Es para ir rápido
    mientras se trabaja: antes de cada pull request, la pasada entera."""
    nombres, ref, _, _ = leer_argumentos(argv, mutantes)
    if ref is None:
        return nombres
    cambios = cambiados_desde(ref)
    if any(es_global(c) for c in cambios):
        print(f"desde {ref}: cambió algo que afecta a todos; se corren todos", flush=True)
        return nombres
    matanzas = leer_json(registro) or {}
    base_cambios = {os.path.basename(c) for c in cambios if c.startswith("pruebas/navegador/")}
    elegidos = []
    for n in nombres:
        fichero = mutantes[n][0]
        quien = matanzas.get(n)
        if (fichero in cambios or not quien or not all(asesino_vale(q) for q in quien)
                or any(q in cambios or (q.startswith("navegador:") and q[10:] in base_cambios)
                       for q in quien)):
            elegidos.append(n)
    print(f"desde {ref}: {len(elegidos)} de {len(nombres)} mutantes", flush=True)
    return elegidos


def olvidar_matanza(registro, nombre):
    """Un mutante que no salió MUERTO pierde su registro: la siguiente pasada con --desde lo corre."""
    datos = leer_json(registro) or {}
    if nombre in datos:
        del datos[nombre]
        escribir_registro(registro, datos)


def escribir_registro(registro, datos):
    os.makedirs(os.path.dirname(registro), exist_ok=True)
    with open(registro + ".nuevo", "w", encoding="utf-8") as fh:
        json.dump(datos, fh, ensure_ascii=False, indent=0, sort_keys=True)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(registro + ".nuevo", registro)


def apuntar_matanza(registro, nombre, quien):
    """Apunta en `registro` qué ficheros de prueba mataron al mutante `nombre` (sin ninguno, nada:
    un registro vacío no serviría para saltárselo)."""
    if not quien:
        olvidar_matanza(registro, nombre)
        return
    datos = leer_json(registro) or {}
    datos[nombre] = quien
    escribir_registro(registro, datos)


def ejecutar_mutantes(elegidos, mutantes, registro, copia_fn, correr_fn, trabajos, al_error=None):
    """Corre los mutantes `elegidos`, `trabajos` a la vez, cada uno en su copia (de `copia_fn`), con
    `correr_fn(d, nombre, fichero, asesinos)` -> (caídas, errores). Cada resultado se imprime al
    llegar, y el registro se escribe aquí, en un solo hilo. Devuelve los vivos o con error, en el
    orden pedido."""
    matanzas = leer_json(registro) or {}

    def uno(nombre):
        fichero, a, b = mutantes[nombre]
        d = copia_fn()
        try:
            ruta = os.path.join(d, fichero)
            with open(ruta, encoding="utf-8") as fh:
                texto = fh.read()
            if texto.count(a) != 1:
                return nombre, "FRAGMENTO", f"FRAGMENTO no único o ausente: {nombre}", None
            with open(ruta, "w", encoding="utf-8") as fh:
                fh.write(texto.replace(a, b))
            asesinos = [q for q in matanzas.get(nombre) or [] if asesino_vale(q)]
            caidas, errores = correr_fn(d, nombre, fichero, asesinos)
            estado = "ERROR" if errores else "MUERTO" if caidas else "VIVO"
            detalle = f"caen {', '.join(caidas) or 'ninguna'}"
            if errores:
                detalle += f"; no corren {', '.join(errores)}"
                if al_error:
                    detalle += al_error(d, nombre)
            quien = ficheros_que_caen(d) if estado == "MUERTO" else None
            return nombre, estado, f"{estado:6} {nombre}: {detalle}", quien
        finally:
            shutil.rmtree(d, ignore_errors=True)

    malos = set()
    with ThreadPoolExecutor(max_workers=trabajos) as hilos:
        for futuro in as_completed([hilos.submit(uno, n) for n in elegidos]):
            nombre, estado, linea, quien = futuro.result()
            print(linea, flush=True)
            if estado == "MUERTO":
                apuntar_matanza(registro, nombre, quien)
            else:
                olvidar_matanza(registro, nombre)
                malos.add(nombre)
    return [n for n in elegidos if n in malos]


def final(malos, corridos, total, modo):
    """La última línea, la que se pega en la solicitud: qué quedó, cuántos se corrieron y cómo
    (pasada entera, nombrados o --desde REF)."""
    return f"vivos o con error: {malos} ({corridos} de {total} mutantes; {modo})"


def leer_json(ruta):
    try:
        with open(ruta, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return None


def ejecutar(args, cwd, env, plazo, registro=None):
    """Corre una suite y espera. Si pasa el plazo, mata el grupo entero de procesos (npx, node y lo
    que hayan lanzado) y devuelve False: un mutante que cuelga una suite es un ERROR, no una muerte ni
    un corredor que se cae. Con `registro`, lo que escribe la suite queda en ese fichero (para saber,
    si se cuelga o no corre, dónde)."""
    salida = open(registro, "w", encoding="utf-8") if registro else subprocess.DEVNULL
    try:
        p = subprocess.Popen(args, cwd=cwd, env=env, stdout=salida, stderr=subprocess.STDOUT,
                             start_new_session=True)
    finally:
        if registro:
            salida.close()
    try:
        p.wait(timeout=plazo)
        return True
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, signal.SIGKILL)
        p.wait()
        return False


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


def correr(d, fichero=None, asesinos=None):
    """Devuelve (suites con pruebas que fallan, suites que no llegaron a correr).

    Basta con una prueba que caiga: cada suite para en el primer fallo (--bail=1, --max-failures=1)
    y la de navegador, la cara, solo corre si las unitarias no mataron al mutante.
    """
    entorno = dict(os.environ, MAE_WEB_PUERTO=str(puerto_libre()))
    caidas, errores = [], []
    if asesinos:
        caidas = asesinos_primero(d, asesinos, entorno)
        if caidas:
            return caidas, errores
    if fichero:
        caidas = relacionadas(d, fichero, entorno)
        if caidas:
            return caidas, errores

    salida = os.path.join(d, "vitest.json")
    if not ejecutar(["npx", "vitest", "run", "--bail=1", SIN_CACHE, "--reporter=json",
                     f"--outputFile={salida}"], d, entorno, 300):
        errores.append("unidad (colgada)")
        return caidas, errores
    v = leer_json(salida)
    if v is None or v.get("numTotalTests", 0) == 0:
        errores.append("unidad")
    elif v.get("numFailedTests", 0) > 0:
        caidas.append(caida("unidad", fallidas_vitest(v)))
        return caidas, errores
    elif not v.get("success", False):
        errores.append("unidad")  # falló algo que no es una prueba (un fichero que no carga)
    elif (menos := menos_pruebas("unidad", pasaron_vitest(v, d))):
        errores.append(menos)

    salida = os.path.join(d, "playwright.json")
    if not ejecutar(["npx", "playwright", "test", "--max-failures=1", "--reporter=json"], d,
                    dict(entorno, PLAYWRIGHT_JSON_OUTPUT_NAME=salida), 600):
        errores.append("navegador (colgada)")
        return caidas, errores
    p = leer_json(salida)
    estad = (p or {}).get("stats", {})
    # Una prueba que se pasa de tiempo también cuenta como caída ("unexpected"): por eso se dice qué
    # prueba cayó; si no es la del mecanismo mutado, es una prueba inestable. Va antes que "errors":
    # al parar en el primer fallo, Playwright puede dejar ahí el aviso de que paró.
    if estad.get("unexpected", 0) > 0:
        caidas.append(caida("navegador", fallidas_playwright(p)))
    elif p is None or p.get("errors"):
        errores.append("navegador")  # p. ej., el servidor web no arrancó
    elif estad.get("expected", 0) == 0:
        errores.append("navegador")
    elif (menos := menos_pruebas("navegador", pasaron_playwright(p))):
        errores.append(menos)
    return caidas, errores


REGISTRO = os.path.join(RAIZ, ".cache", "mutantes-matanzas-mae-org.json")


def main(argv):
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
        malos = mutar(elegidos, trabajos)
    finally:
        quitar_instantanea()
    if malos is None:
        return 1
    print(final(malos, len(elegidos), len(M), modo), flush=True)
    return 1 if malos else 0


def mutar(elegidos, trabajos=1):
    """Corre los mutantes `elegidos`: los que quedan vivos o con error, o None si la copia sin mutar
    no pasa."""
    d = copia()
    caidas, errores = correr(d)
    shutil.rmtree(d)
    if caidas or errores:
        print(f"la copia sin mutar no pasa (caen: {caidas}; errores: {errores}): no se puede mutar",
              flush=True)
        return None
    print(f"sin mutar: todo pasa ({trabajos} a la vez)", flush=True)
    return ejecutar_mutantes(elegidos, M, REGISTRO, lambda: copia(),
                             lambda d, _n, f, a: correr(d, f, a), trabajos)

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
