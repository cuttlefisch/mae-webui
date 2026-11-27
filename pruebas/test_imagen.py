# SPDX-License-Identifier: GPL-3.0-or-later
"""La imagen del servidor (Dockerfile, docs/despliegue.org): lo que tiene que seguir siendo cierto sin
construirla.

- Su Node es el de la integración continua (.gitlab-ci.yml, NODE_IMAGE), por digest: lo que se prueba
  es lo que corre.
- Lo que corre no lleva node_modules: el servidor (src/servicio/bff/principal.ts y todo lo que importa,
  sin contar los «import type», que Node quita) solo usa módulos de Node y ficheros de src/. Un import
  de un paquete de npm rompería el arranque de la imagen.
- El contexto (.dockerignore) es una lista cerrada: nunca .cache/ (los secretos de desarrollo).
Solo biblioteca estándar.
"""

import os
import re
import unittest

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENTRADA = "src/servicio/bff/principal.ts"

# Un import o export con «from»; el grupo 1 dice si es solo de tipos (Node lo quita al cargar).
IMPORT = re.compile(r'^\s*(?:import|export)\s+(type\s+)?[^;]*?\bfrom\s+"([^"]+)"', re.M | re.S)
# Uno sin «from» (import "x";) o dinámico (import("x")).
IMPORT_SUELTO = re.compile(r'^\s*import\s+"([^"]+)"|\bimport\(\s*"([^"]+)"', re.M)


def leer(ruta):
    with open(os.path.join(RAIZ, ruta), encoding="utf-8") as fh:
        return fh.read()


def cierre(entrada, leer_fichero=leer):
    """(ficheros del cierre, imports que no son relativos) desde `entrada`."""
    vistos, fuera, pendientes = set(), set(), [entrada]
    while pendientes:
        f = pendientes.pop()
        if f in vistos:
            continue
        vistos.add(f)
        texto = leer_fichero(f)
        destinos = [(m.group(1), m.group(2)) for m in IMPORT.finditer(texto)]
        destinos += [(None, a or b) for a, b in IMPORT_SUELTO.findall(texto)]
        for solo_tipos, destino in destinos:
            if solo_tipos:
                continue
            if destino.startswith("."):
                pendientes.append(os.path.normpath(os.path.join(os.path.dirname(f), destino)))
            else:
                fuera.add(destino)
    return vistos, fuera


class Imagen(unittest.TestCase):
    def test_node_de_la_integracion_continua(self):
        imagen = re.search(r"^ARG NODE_IMAGE=(\S+)\s*$", leer("Dockerfile"), re.M)
        self.assertIsNotNone(imagen)
        self.assertRegex(imagen.group(1), r"@sha256:[0-9a-f]{64}$")
        # La misma que la de la integración continua, donde la hay (la CI corre siempre con su
        # .gitlab-ci.yml; una copia sin CI no tiene con qué compararla).
        if os.path.exists(os.path.join(RAIZ, ".gitlab-ci.yml")):
            ci = re.search(r"^\s*NODE_IMAGE:\s*(\S+)\s*$", leer(".gitlab-ci.yml"), re.M)
            self.assertIsNotNone(ci)
            self.assertEqual(imagen.group(1), ci.group(1))
        # Las dos etapas, de esa imagen.
        froms = re.findall(r"^FROM\s+(\S+)", leer("Dockerfile"), re.M)
        self.assertEqual(froms, ["${NODE_IMAGE}", "${NODE_IMAGE}"])

    def test_la_integracion_continua_pone_el_commit_en_la_imagen(self):
        # Cada línea del registro de actividad lleva la versión (MAE_WEB_VERSION): la imagen de main la
        # tiene que llevar, la de su commit. Una copia sin CI no tiene trabajo que mirar.
        self.assertRegex(leer("Dockerfile"), r"(?m)^ARG MAE_WEB_VERSION=")
        if not os.path.exists(os.path.join(RAIZ, ".gitlab-ci.yml")):
            return
        ci = leer(".gitlab-ci.yml")
        construir = re.search(r"^\s*- docker build .*$", ci, re.M)
        self.assertIsNotNone(construir)
        self.assertIn('--build-arg "MAE_WEB_VERSION=$CI_COMMIT_SHA"', construir.group(0))

    def test_el_servidor_solo_usa_modulos_de_node(self):
        ficheros, fuera = cierre(ENTRADA)
        self.assertIn("src/servicio/bff/servidor.ts", ficheros)
        for f in ficheros:
            self.assertTrue(f.startswith("src/"), f)
        no_de_node = sorted(d for d in fuera if not d.startswith("node:"))
        self.assertEqual(no_de_node, [], "lo que corre no lleva node_modules")

    def test_el_cierre_ve_un_paquete(self):
        # Que la comprobación de arriba pueda fallar: un paquete, detrás de un import relativo, se ve;
        # uno de solo tipos, no.
        falsos = {
            "a.ts": 'import { b } from "./b.ts";\nimport type { T } from "paquete-de-tipos";\n',
            "b.ts": 'import {\n  x,\n  type Y,\n} from "ws";\nexport const b = 1;\n',
        }
        _, fuera = cierre("a.ts", lambda f: falsos[f])
        self.assertEqual(fuera, {"ws"})
        _, fuera = cierre("c.ts", lambda f: 'const m = await import("yjs");\n')
        self.assertEqual(fuera, {"yjs"})

    def test_la_prueba_de_la_imagen_la_corre_como_dice_el_despliegue(self):
        # Lo que docs/despliegue.org pide al arrancar (su docker run) es lo que prueba
        # scripts/probar-imagen.sh, en los dos docker run de la prueba: si uno de los dos cambia, el
        # otro también.
        doc = leer("docs/despliegue.org")
        ejemplo = re.search(r"^docker run (.*?)\\\n", doc, re.M)
        self.assertIsNotNone(ejemplo)
        banderas = ejemplo.group(1).split()
        self.assertEqual(banderas, ["--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges"])
        prueba = leer("scripts/probar-imagen.sh")
        corridas = re.findall(r"^(?:if )?docker run (?:-d )?--name .*?(?=\$\(configuracion\))", prueba, re.M | re.S)
        self.assertEqual(len(corridas), 2)
        for c in corridas:
            for b in ("--read-only", "--cap-drop ALL", "--security-opt no-new-privileges", "--network none"):
                self.assertIn(b, " ".join(c.split()))

    def test_el_contexto_lleva_todo_lo_de_vendor(self):
        # La construcción del editor (COPY vendor/ vendor/) importa de vendor/: un directorio que falta
        # en la lista cerrada no llega al contexto y la imagen no se construye. Pasó con
        # vendor/mae-sitio (27/11): la solicitud no construye la imagen, así que solo falló en main.
        reglas = {l.strip() for l in leer(".dockerignore").splitlines()}
        for d in sorted(os.listdir(os.path.join(RAIZ, "vendor"))):
            if os.path.isdir(os.path.join(RAIZ, "vendor", d)):
                self.assertIn(f"!vendor/{d}/", reglas, f"vendor/{d}/ no está en .dockerignore")

    def test_contexto_en_lista_cerrada(self):
        lineas = [l.strip() for l in leer(".dockerignore").splitlines()]
        reglas = [l for l in lineas if l and not l.startswith("#")]
        self.assertEqual(reglas[0], "*")
        for r in reglas[1:]:
            self.assertTrue(r.startswith("!"), r)
            self.assertNotIn(".cache", r)
            self.assertNotIn("node_modules", r)


if __name__ == "__main__":
    unittest.main()
