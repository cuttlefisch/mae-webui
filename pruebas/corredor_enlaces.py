# SPDX-License-Identifier: GPL-3.0-or-later
"""El corredor de pruebas/mutar_comprobar_enlaces.py (las listas están allí; esto, aparte, para que
sus propios mutantes no encuentren su ancla también en la lista). Ver allí qué hace y los veredictos.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

COMPROBADOR = "scripts/comprobar-enlaces.py"
PRUEBA_DEL_COMPROBADOR = "test_comprobar_enlaces.py"

MUERTO, VIVO, NO_VIABLE, ERROR = "MUERTO", "VIVO", "NO VIABLE", "ERROR"

# Corre una prueba (sys.argv[2], «modulo.Clase.prueba») de pruebas/ (sys.argv[1]) y dice, en una
# línea JSON, qué pasó: si no cargó, cuántas corrieron, cuáles fallaron por una aserción y cuáles
# lanzaron otra cosa. Para en el primer fallo.
CONDUCTOR = r"""
import json, os, sys, unittest
sys.path.insert(0, sys.argv[1])
cargador = unittest.TestLoader()
try:
    suite = cargador.loadTestsFromName(sys.argv[2])
except Exception as e:
    print(json.dumps({"carga": f"{type(e).__name__}: {e}"}))
    sys.exit(0)
def planas(s):
    for t in s:
        yield from (planas(t) if isinstance(t, unittest.TestSuite) else [t])
fallidas = [t for t in planas(suite) if isinstance(t, unittest.loader._FailedTest)]
if cargador.errors or fallidas:
    print(json.dumps({"carga": (cargador.errors or [str(fallidas[0])])[0].strip().splitlines()[-1]}))
    sys.exit(0)
with open(os.devnull, "w") as nada:
    r = unittest.TextTestRunner(stream=nada, failfast=True).run(suite)
print(json.dumps({"corridas": r.testsRun,
                  "fallos": [[t.id(), m] for t, m in r.failures],
                  "errores": [[t.id(), m] for t, m in r.errors]}))
"""


def raiz_por_omision():
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def entradas(M, M_PRUEBAS):
    """Todas las entradas como {nombre: (fichero, fragmento, sustituto, «fichero.py:Clase.prueba»)}."""
    todas = {n: (COMPROBADOR, a, b, f"{PRUEBA_DEL_COMPROBADOR}:{p}") for n, (a, b, p) in M.items()}
    todas.update(M_PRUEBAS)
    return todas


def copia(wt):
    """Una copia de pruebas/ y de los scripts en Python (el comprobador y los que prueban las de
    M_PRUEBAS, como scripts/registro-revision.py), en TMPDIR."""
    d = tempfile.mkdtemp(prefix="enlaces-", dir=os.environ.get("TMPDIR"))
    try:
        shutil.copytree(os.path.join(wt, "pruebas"), os.path.join(d, "pruebas"),
                        ignore=shutil.ignore_patterns("__pycache__"))
        os.makedirs(os.path.join(d, "scripts"))
        for nombre in sorted(os.listdir(os.path.join(wt, "scripts"))):
            if nombre.endswith(".py"):
                shutil.copy2(os.path.join(wt, "scripts", nombre), os.path.join(d, "scripts", nombre))
    except BaseException:
        shutil.rmtree(d, ignore_errors=True)
        raise
    return d


def correr_prueba(d, prueba):
    """Lo que dice CONDUCTOR de la prueba «fichero.py:Clase.prueba» en la copia `d` (un dict)."""
    fichero, _, nombre = prueba.partition(":")
    ident = f"{fichero[:-3]}.{nombre}"
    r = subprocess.run([sys.executable, "-B", "-I", "-c", CONDUCTOR, os.path.join(d, "pruebas"),
                        ident], capture_output=True, text=True, timeout=300)
    try:
        return json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        return {"carga": f"el conductor salió con {r.returncode}: {r.stderr.strip()[-300:]}"}


def carga_el_comprobador(d):
    """None si el comprobador de la copia `d` compila y se importa; si no, por qué."""
    ruta = os.path.join(d, COMPROBADOR)
    orden = ("import importlib.util, sys; e = importlib.util.spec_from_file_location('c', sys.argv[1]);"
             " e.loader.exec_module(importlib.util.module_from_spec(e))")
    r = subprocess.run([sys.executable, "-B", "-I", "-c", orden, ruta], capture_output=True,
                       text=True, timeout=60)
    if r.returncode != 0:
        return (r.stderr.strip().splitlines() or ["?"])[-1]
    return None


def veredicto(r):
    """(veredicto, detalle) de lo que dijo CONDUCTOR. Solo una aserción que falla es MUERTO."""
    if "carga" in r:
        return NO_VIABLE, f"no carga: {r['carga']}"
    if r.get("fallos"):
        ident, mensaje = r["fallos"][0]
        ultima = (mensaje.strip().splitlines() or [""])[-1]
        return MUERTO, f"cae {ident} ({ultima})"
    if r.get("errores"):
        ident, mensaje = r["errores"][0]
        return ERROR, f"{ident} lanza {(mensaje.strip().splitlines() or [''])[-1]}"
    if not r.get("corridas"):
        return ERROR, "no corrió ninguna prueba (¿el nombre ya no casa?)"
    return VIVO, f"pasa {r['corridas']} prueba(s)"


def linea_base(wt, pruebas, correr=correr_prueba):
    """Las pruebas nombradas, sin mutar, en una copia: [] si todas pasan; si no, qué falla."""
    d = copia(wt)
    try:
        malas = []
        for p in sorted(set(pruebas)):
            v, detalle = veredicto(correr(d, p))
            if v != VIVO:
                malas.append(f"{p}: {v}, {detalle}")
        return malas
    finally:
        shutil.rmtree(d, ignore_errors=True)


def mutante(wt, nombre, entrada, correr=correr_prueba):
    """(veredicto, detalle) de un mutante: su fragmento en una copia y su prueba, sola."""
    fichero, a, b, prueba = entrada
    with open(os.path.join(wt, fichero), encoding="utf-8") as fh:
        texto = fh.read()
    if texto.count(a) != 1:
        return "FRAGMENTO", "fragmento no único o ausente"
    d = copia(wt)
    try:
        with open(os.path.join(d, fichero), "w", encoding="utf-8") as fh:
            fh.write(texto.replace(a, b))
        if fichero == COMPROBADOR and (motivo := carga_el_comprobador(d)):
            return NO_VIABLE, f"el comprobador no carga: {motivo}"
        return veredicto(correr(d, prueba))
    finally:
        shutil.rmtree(d, ignore_errors=True)


def main(argv, M, M_PRUEBAS):
    wt = raiz_por_omision()
    if argv and os.path.isdir(argv[0]):
        wt, argv = os.path.abspath(argv[0]), argv[1:]
    todas = entradas(M, M_PRUEBAS)
    desconocidos = [n for n in argv if n not in todas]
    if desconocidos:
        print(f"uso: mutantes que no existen: {desconocidos}", flush=True)
        return 2
    elegidos = argv or list(todas)
    malas = linea_base(wt, [todas[n][3] for n in elegidos])
    if malas:
        for m in malas:
            print(f"sin mutar no pasa: {m}", flush=True)
        print("la línea base no pasa: no se muta nada", flush=True)
        return 1
    print(f"sin mutar: pasan las {len({todas[n][3] for n in elegidos})} pruebas nombradas",
          flush=True)
    malos = []
    with ThreadPoolExecutor(max_workers=min(4, os.cpu_count() or 1)) as hilos:
        for nombre, (v, detalle) in zip(elegidos, hilos.map(
                lambda n: mutante(wt, n, todas[n]), elegidos)):
            print(f"{v:9} {nombre}: {detalle}", flush=True)
            if v != MUERTO:
                malos.append(nombre)
    print(f"no muertos: {malos} ({len(elegidos)} de {len(todas)} mutantes)", flush=True)
    return 1 if malos else 0

