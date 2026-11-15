# SPDX-License-Identifier: GPL-3.0-or-later
"""Mutantes de scripts/comprobar-enlaces.py: cada uno quita un mecanismo y alguna prueba tiene que caer.

ADR-0013: una prueba que no cae cuando se rompe su mecanismo no prueba nada. Cada entrada de M
sustituye un fragmento del comprobador (que tiene que aparecer una sola vez) y ejecuta las pruebas
contra esa copia. Sale con 1 si algún mutante sobrevive o si un fragmento ya no existe (el
comprobador cambió y la lista de mutantes también tiene que cambiar).

También los de las otras comprobaciones en Python que no tienen corredor propio (M_PRUEBAS): cada
entrada dice su fichero, el fragmento, el cambio y la prueba que tiene que caer («fichero:filtro», el
-k de unittest). Esas corren en una copia de pruebas/, y antes, sin mutar, tienen que pasar en ella.
Las del comprobador corren solo test_comprobar_enlaces.py: las demás pruebas no lo miran, y la de las
anclas (test_mutantes_anclas.py) cae en cualquier copia mutada (su ancla ya no está).

Uso: python3 pruebas/mutar_comprobar_enlaces.py
"""
import os, shutil, subprocess, sys, tempfile
WT = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = open(os.path.join(WT, "scripts/comprobar-enlaces.py"), encoding="utf-8").read()
M = {
 # resolución de rutas
 "ruta siempre válida": ('    resuelto, motivo = repo.resolver(rel, ruta)\n    if motivo:\n        return motivo', '    resuelto, motivo = repo.resolver(rel, ruta)\n    if False:\n        return motivo'),
 "sin comprobar salida": ('        if destino == ".." or destino.startswith("../"):', '        if False:'),
 "existencia en disco basta": ('        es_fichero = destino in self.ficheros', '        es_fichero = os.path.exists(os.path.join(self.raiz, destino))'),
 "relativo a la raíz": ('os.path.join(os.path.dirname(rel_origen), ruta)', 'os.path.join("", ruta)'),
 "absoluta sin rechazar": ('        if ruta.startswith("~") or os.path.isabs(ruta):', '        if False:'),
 "raíz sin normalizar": ('        if destino == ".":\n            destino = ""', '        if False:\n            destino = ""'),
 "enlace simbólico fuera aceptado": ('        if not self.dentro(destino):', '        if False:'),
 "enlace simbólico roto aceptado": ('        if not os.path.exists(os.path.join(self.raiz, destino)):\n            return None, "es un enlace simbólico roto"', '        if False:\n            return None, "es un enlace simbólico roto"'),
 "barra final aceptada": ('        if ruta.endswith("/") and not es_directorio:', '        if False:'),
 "ruta vacía aceptada": ('        if not ancla:\n            return "ruta vacía"', '        if not ancla:\n            return None'),
 "ignorados revisados": ('"--others", "--exclude-standard"]', '"--others"]'),
 "borrados cuentan": ('    return {r for r in rutas if os.path.lexists(os.path.join(raiz, r))}', '    return rutas'),
 # lo que no es un enlace
 "sin quitar verbatim": ('        return EN_LINEA.sub(lambda m: " " * len(m.group(0)), segmento)', '        return segmento'),
 "verbatim cruza celdas": ('    if linea.lstrip().startswith("|"):', '    if False:'),
 "verbatim sin delimitador previo": ('(?:(?<=^)|(?<=[\\s\\-(\'\\"{]))', ''),
 "verbatim sin delimitador final": ('(?=$|[\\s\\-.,:!?;\'\\")}\\\\\\[])', ''),
 "sin quitar bloques": ('            if inicio.group(1).lower() in BLOQUES_LITERALES:', '            if False:'),
 "todos los bloques literales": ('            if inicio.group(1).lower() in BLOQUES_LITERALES:', '            if True:'),
 "bloques sensibles a mayúsculas": ('BLOQUE_INICIO = re.compile(r"^\\s*#\\+begin_(\\w+)", re.I)', 'BLOQUE_INICIO = re.compile(r"^\\s*#\\+begin_(\\w+)")'),
 "cualquier fin cierra": ('            if fin and fin.group(1).lower() == abierto[0]:', '            if fin:'),
 "bloque sin cerrar aceptado": ('    if abierto:\n        fallos.append', '    if False:\n        fallos.append'),
 "anchura fija comprobada": ('        if BLOQUE_FIN.match(linea) or LINEA_LITERAL.match(linea):', '        if BLOQUE_FIN.match(linea):'),
 "ids del texto crudo": ('        ids.update(DEFINICION_ID.findall(limpio))', '        ids.update(DEFINICION_ID.findall(textos[rel]))'),
 # forma de los enlaces
 "descripción voraz cruza enlaces": ('(?:\\[((?:(?!\\[\\[).)*?)\\])?', '(?:\\[(.*?)\\])?'),
 "sin escapes en el destino": ('ESCAPE.sub(r"\\1", m.group(1)).strip()', 'm.group(1).strip()'),
 "corchetes sueltos aceptados": ('            fallos.append(f"{rel}:{linea}: «[[» que no forma', '            None and fallos.append(f"{rel}:{linea}: «[[» que no forma'),
 "sin enlaces entre ángulos": ('        for m in ENLACE_ANGULOS.finditer(limpio):', '        for m in []:'),
 "sin enlaces sueltos": ('        for m in ENLACE_SUELTO.finditer(limpio):', '        for m in []:'),
 "puntuación en el enlace suelto": ('m.group(1).rstrip(".,;:!?\'\\"")', 'm.group(1)'),
 "línea mal contada": ('            linea = limpios[rel].count("\\n", 0, inicio) + 1', '            linea = limpios[rel].count("\\n", 0, inicio)'),
 # anclas
 "ancla encabezado sin comprobar": ('            return f"no hay ningún encabezado', '            return None and f"no hay ningún encabezado'),
 "ancla custom_id sin comprobar": ('            return f"no hay ningún CUSTOM_ID', '            return None and f"no hay ningún CUSTOM_ID'),
 "opción de búsqueda aceptada": ('    return f"la opción de búsqueda', '    return None and f"la opción de búsqueda'),
 "ancla en no-org": ('        if resuelto not in repo.ficheros or not resuelto.endswith(".org") \\\n                or not os.path.isfile(os.path.join(repo.raiz, resuelto)):', '        if not resuelto.endswith(".org"):'),
 "sin palabras TODO del fichero": ('                palabras.add(re.sub(r"\\(.*\\)$", "", p))', '                pass'),
 "sin DONE": ('    palabras = {"TODO", "DONE", "COMMENT"}', '    palabras = {"TODO", "COMMENT"}'),
 "sin quitar prioridad": ('    return PRIORIDAD.sub("", crudo).strip()', '    return crudo.strip()'),
 "sin quitar etiquetas": ('    crudo = ETIQUETAS_FINAL.sub("", crudo.strip())', '    crudo = crudo.strip()'),
 "sin quitar contador": ('    crudo = CONTADOR_FINAL.sub("", crudo)', '    pass'),
 # tipos
 "id sin comprobar": ('            return "ningún fichero del repositorio define ese :ID:"', '            return None'),
 "tipo desconocido aceptado": ('        return "tipo de enlace no reconocido', '        return None and "tipo de enlace no reconocido'),
 "URL comprobada": ('    if destino.startswith(SIN_COMPROBAR):\n        return None', '    if False:\n        return None'),
 "sin rutas sin esquema": ('    elif destino.startswith(("./", "../", "/", "~")):\n        ruta = destino', '    elif False:\n        ruta = destino'),
 # lectura y salida
 "no UTF-8 sin informar": ('        except NoLegible as e:\n            fallos.append(f"{rel}: {e}")\n            continue', '        except NoLegible as e:\n            continue'),
 "sin org pasa": ('        print("\\nNo hay ningún fichero org: ¿raíz equivocada?")\n        return 1', '        print("\\nNo hay ningún fichero org: ¿raíz equivocada?")\n        return 0'),
 "fallos salen 0": ('        print(f"\\n{len(fallos)} fallo(s).")\n        return 1', '        print(f"\\n{len(fallos)} fallo(s).")\n        return 0'),
}
# Las anclas de pruebas/test_mutantes_anclas.py: que caiga si deja pasar lo que tiene que ver.
M_PRUEBAS = {
 "anclas: una que está dos veces vale": ("pruebas/test_mutantes_anclas.py", "            if veces != 1:", "            if veces == 0:", "test_mutantes_anclas.py:Comprobador"),
 "anclas: una que no está vale": ("pruebas/test_mutantes_anclas.py", "            if veces != 1:", "            if veces > 1:", "test_mutantes_anclas.py:Comprobador"),
 "anclas: un nombre repetido vale": ("pruebas/test_mutantes_anclas.py", '                    problemas.append(f"{lista}: el mutante «{n}» está más de una vez")\n', "                    pass\n", "test_mutantes_anclas.py:Comprobador"),
 "anclas: solo la lista M": ("pruebas/test_mutantes_anclas.py", '(destino.id == "M" or destino.id.startswith("M_"))', '(destino.id == "M")', "test_mutantes_anclas.py:Comprobador"),
}


def unittest_en(d, patron, filtro=None):
    orden = [sys.executable, "-B", "-m", "unittest", "discover", "-s", f"{d}/pruebas", "-p", patron]
    return subprocess.run(orden + (["-k", filtro] if filtro else []), capture_output=True, text=True)


def copia_de_pruebas():
    d = tempfile.mkdtemp(dir=os.environ.get("TMPDIR"))
    shutil.copytree(f"{WT}/pruebas", f"{d}/pruebas", ignore=shutil.ignore_patterns("__pycache__"))
    return d


vivos = []
for prueba in sorted({p for *_, p in M_PRUEBAS.values()}):
    d = copia_de_pruebas()
    r = unittest_en(d, *prueba.split(":"))
    shutil.rmtree(d)
    if r.returncode != 0:
        print(f"ERROR  sin mutar, {prueba} no pasa en la copia:\n{r.stderr}", flush=True)
        sys.exit(1)
for nombre, (fichero, a, b, prueba) in M_PRUEBAS.items():
    d = copia_de_pruebas()
    texto = open(f"{WT}/{fichero}", encoding="utf-8").read()
    assert texto.count(a) == 1, f"patrón no único o ausente: {nombre}"
    open(f"{d}/{fichero}", "w", encoding="utf-8").write(texto.replace(a, b))
    r = unittest_en(d, *prueba.split(":"))
    estado = "MUERTO" if r.returncode != 0 else "VIVO"
    if estado == "VIVO": vivos.append(nombre)
    fallidas = [l for l in r.stderr.splitlines() if l.startswith(("FAIL:", "ERROR:"))]
    print(f"{estado:6} {nombre}: {len(fallidas)} prueba(s) caen", flush=True)
    shutil.rmtree(d)
for nombre, (a, b) in M.items():
    assert src.count(a) == 1, f"patrón no único o ausente: {nombre}"
    d = tempfile.mkdtemp(dir=os.environ.get("TMPDIR"))
    os.makedirs(f"{d}/scripts"); shutil.copytree(f"{WT}/pruebas", f"{d}/pruebas")
    open(f"{d}/scripts/comprobar-enlaces.py", "w", encoding="utf-8").write(src.replace(a, b))
    r = unittest_en(d, "test_comprobar_enlaces.py")
    estado = "MUERTO" if r.returncode != 0 else "VIVO"
    if estado == "VIVO": vivos.append(nombre)
    fallidas = [l for l in r.stderr.splitlines() if l.startswith(("FAIL:", "ERROR:"))]
    print(f"{estado:6} {nombre}: {len(fallidas)} prueba(s) caen", flush=True)
    shutil.rmtree(d)
print("vivos:", vivos)
sys.exit(1 if vivos else 0)
