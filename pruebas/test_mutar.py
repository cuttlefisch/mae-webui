# SPDX-License-Identifier: GPL-3.0-or-later
"""Pruebas de lo que hace barato al corredor de mutantes sin que pruebe menos (pruebas/mutar_mae_org.py,
que también usa pruebas/mutar_demonio.py): la foto de la copia de trabajo, la línea base de pruebas
que pasan, los ficheros de prueba que mataron a un mutante y la elección con --desde; y de lo que lo
hace correr varios a la vez sin mentir: los hilos de cada suite, la confirmación sin mutar de cada
MUERTO, la siembra de cada llamada y cómo se para (un fallo o un Ctrl-C).

Cada prueba está pensada para caer si se quita el mecanismo que nombra; se comprueba rompiéndolo.
Solo biblioteca estándar.
"""

import contextlib
import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mutar_mae_org as base  # noqa: E402


class Foto(unittest.TestCase):
    """Cada mutante sale de la foto que se hizo al empezar, no de la copia de trabajo viva."""

    def setUp(self):
        self.raiz = tempfile.mkdtemp(prefix="raiz-")
        self.tmp = tempfile.mkdtemp(prefix="copias-")
        self.antes = (base.RAIZ, os.environ.get("TMPDIR"))
        base.RAIZ = self.raiz
        os.environ["TMPDIR"] = self.tmp
        os.makedirs(os.path.join(self.raiz, "node_modules"))
        os.makedirs(os.path.join(self.raiz, "src"))
        for rel, texto in (("src/a.ts", "uno\n"), ("pruebas.test.ts", "prueba\n")):
            with open(os.path.join(self.raiz, rel), "w", encoding="utf-8") as fh:
                fh.write(texto)
        subprocess.run(["git", "init", "-q", self.raiz], check=True)
        with open(os.path.join(self.raiz, ".gitignore"), "w", encoding="utf-8") as fh:
            fh.write("node_modules\n")

    def tearDown(self):
        base.quitar_instantanea()
        base.RAIZ = self.antes[0]
        if self.antes[1] is None:
            os.environ.pop("TMPDIR", None)
        else:
            os.environ["TMPDIR"] = self.antes[1]
        subprocess.run(["rm", "-rf", self.raiz, self.tmp], check=True)

    def test_lo_que_cambia_despues_de_la_foto_no_llega_a_las_copias(self):
        base.instantanea()
        # Mientras corre: se edita un fichero y se borra una prueba en la copia de trabajo.
        with open(os.path.join(self.raiz, "src/a.ts"), "w", encoding="utf-8") as fh:
            fh.write("dos\n")
        os.remove(os.path.join(self.raiz, "pruebas.test.ts"))
        d = base.copia()
        with open(os.path.join(d, "src/a.ts"), encoding="utf-8") as fh:
            self.assertEqual(fh.read(), "uno\n")
        self.assertTrue(os.path.exists(os.path.join(d, "pruebas.test.ts")))
        self.assertTrue(os.path.islink(os.path.join(d, "node_modules")))

    def test_sin_foto_no_hay_copia(self):
        with self.assertRaises(RuntimeError):
            base.copia()


class LineaBase(unittest.TestCase):
    def setUp(self):
        base.LINEA_BASE.clear()
        self.addCleanup(base.LINEA_BASE.clear)

    def test_que_deje_de_pasar_una_prueba_de_sin_mutar_es_un_error(self):
        base.fijar_base("unidad", {"a", "b", "c"})
        self.assertIsNone(base.menos_pruebas("unidad", {"a", "b", "c"}))
        self.assertIn("no pasaron 1", base.menos_pruebas("unidad", {"a", "b"}))
        # Una que desaparece y otra que aparece: el número es el mismo, pero falta una.
        self.assertIn("p. ej. c", base.menos_pruebas("unidad", {"a", "b", "d"}))

    def test_un_mutante_nunca_pone_la_linea_base(self):
        # Por qué: si el primero en llegar la pusiera, un mutante con pruebas de menos la dejaría
        # baja y los siguientes saldrían VIVO sin haberlas pasado.
        with self.assertRaises(RuntimeError):
            base.menos_pruebas("navegador", {"x"})
        self.assertNotIn("navegador", base.LINEA_BASE)

    def test_las_pruebas_que_pasaron_en_los_informes(self):
        d = "/copia"
        v = {"testResults": [{"name": "/copia/pruebas/unidad/a.test.ts", "assertionResults": [
            {"status": "passed", "fullName": "g uno"}, {"status": "failed", "fullName": "g dos"},
            {"status": "skipped", "fullName": "g tres"}]}]}
        self.assertEqual(base.pasaron_vitest(v, d), {"pruebas/unidad/a.test.ts › g uno"})
        p = {"suites": [{"title": "", "specs": [], "suites": [{"title": "grupo", "specs": [
            {"file": "e.spec.ts", "title": "t", "tests": [
                {"status": "expected", "projectName": "chromium"},
                {"status": "skipped", "projectName": "firefox"}]}]}]}]}
        self.assertEqual(base.pasaron_playwright(p), {"e.spec.ts › grupo › t [chromium]"})


class Veredictos(unittest.TestCase):
    """Lo que dice cada informe: una aserción que falla mata; un fichero que no carga es NO VIABLE;
    lo demás no decide nada."""

    D = "/copia"

    def vitest(self, **k):
        v = {"numTotalTests": 1, "numFailedTests": 0, "success": True, "testResults": [
            {"name": "/copia/pruebas/unidad/a.test.ts", "status": "passed",
             "assertionResults": [{"status": "passed", "fullName": "t", "title": "t"}]}]}
        v.update(k)
        return v

    def test_una_asercion_que_falla_mata(self):
        v = self.vitest(numFailedTests=1, success=False, testResults=[
            {"name": "/copia/pruebas/unidad/a.test.ts", "status": "failed",
             "assertionResults": [{"status": "failed", "title": "t"}]}])
        self.assertEqual(base.veredicto_vitest(v, self.D, "unidad").tipo, "cae")

    def test_un_fichero_que_no_carga_es_no_viable_y_no_una_muerte(self):
        v = self.vitest(numTotalTests=0, success=False, testResults=[
            {"name": "/copia/pruebas/unidad/a.test.ts", "status": "failed",
             "message": "Transform failed with 1 error", "assertionResults": []}])
        r = base.veredicto_vitest(v, self.D, "unidad")
        self.assertEqual(r.tipo, "no viable")
        self.assertIn("pruebas/unidad/a.test.ts: Transform failed", r.detalle)

    def test_algo_que_no_es_una_prueba_falla_no_corre(self):
        self.assertEqual(base.veredicto_vitest(self.vitest(success=False), self.D, "u").tipo,
                         "no corre")
        self.assertEqual(base.veredicto_vitest(None, self.D, "u").tipo, "no corre")

    def test_un_filtro_que_no_casa_con_nada_es_vacia(self):
        v = self.vitest(testResults=[{"name": "/copia/pruebas/unidad/a.test.ts", "status": "passed",
                                      "assertionResults": [{"status": "skipped", "title": "t"}]}])
        self.assertEqual(base.veredicto_vitest(v, self.D, "unidad").tipo, "vacia")
        self.assertEqual(base.veredicto_playwright({"stats": {"expected": 0}, "suites": []}).tipo,
                         "vacia")

    def test_playwright(self):
        cae = {"stats": {"unexpected": 1}, "suites": []}
        self.assertEqual(base.veredicto_playwright(cae).tipo, "cae")
        self.assertEqual(base.veredicto_playwright({"errors": ["x"], "stats": {}}).tipo, "no corre")
        self.assertEqual(base.veredicto_playwright(None).tipo, "no corre")

    def test_el_patron_solo_casa_con_el_nombre(self):
        import re
        nombre = "g > a (b) [c] 1.5 + x? | $y ^z \\ w / {n}"
        p = base.patron(nombre)
        self.assertTrue(re.fullmatch(p, nombre))
        self.assertFalse(re.search(p, "g > a (b) [c] 105 + x? | $y ^z \\ w / {n}"))
        self.assertFalse(re.search(p, "otro " + nombre))


class QuienLoMato(unittest.TestCase):
    def test_las_pruebas_que_cayeron_de_vitest_y_playwright_con_su_mensaje(self):
        d = tempfile.mkdtemp(prefix="copia-")
        self.addCleanup(subprocess.run, ["rm", "-rf", d], check=True)
        with open(os.path.join(d, "vitest-entorno.json"), "w", encoding="utf-8") as fh:
            json.dump({"testResults": [
                {"name": os.path.join(d, "pruebas/entorno/a.test.ts"),
                 "assertionResults": [{"status": "failed", "ancestorTitles": ["g"], "title": "t",
                                       "failureMessages": ["AssertionError: 1 ≠ 2\n  en x"]}]},
                {"name": os.path.join(d, "pruebas/unidad/b.test.ts"),
                 "assertionResults": [{"status": "passed", "title": "u"}]},
            ]}, fh)
        with open(os.path.join(d, "playwright-navegador.json"), "w", encoding="utf-8") as fh:
            json.dump({"config": {"rootDir": os.path.join(d, "pruebas/navegador/entorno")},
                       "suites": [{"suites": [{"specs": [
                           {"file": "editor.spec.ts", "title": "p",
                            "tests": [{"status": "unexpected", "projectName": "firefox",
                                       "results": [{"error": {"message": "esperaba 3"}}]}]},
                           {"file": "otro.spec.ts", "title": "q",
                            "tests": [{"status": "expected"}]}]}]}]}, fh)
        self.assertEqual(base.ficheros_que_caen(d), [
            ({"suite": "navegador", "fichero": "pruebas/navegador/entorno/editor.spec.ts",
              "prueba": "p", "proyecto": "firefox"}, "esperaba 3"),
            ({"suite": "entorno", "fichero": "pruebas/entorno/a.test.ts", "prueba": "g > t"},
             "AssertionError: 1 ≠ 2\n  en x")])
        self.assertEqual(base.primeras_lineas("\x1b[31mrojo\x1b[0m\n\n2\n3", 2), "rojo\n2")


def sin_slurm(prueba):
    """Sin SLURM_CPUS_PER_TASK mientras dure `prueba` (corren también dentro de un gestor de trabajos)."""
    prueba.enterContext(mock.patch.dict(os.environ))
    os.environ.pop("SLURM_CPUS_PER_TASK", None)


def asesino(fichero, prueba="t", **k):
    return dict({"suite": base.suite_de(fichero), "fichero": fichero, "prueba": prueba}, **k)


class Elegir(unittest.TestCase):
    # Asesinos que existen en el árbol (asesino_vale los comprueba de verdad).
    M = {
        "uno": ("src/a.ts", "x", "y"),
        "dos": ("src/b.ts", "x", "y"),
        "tres": ("src/c.ts", "x", "y"),
        "cuatro": ("src/d.ts", "x", "y"),
        "nuevo": ("src/e.ts", "x", "y"),
        "vacio": ("src/f.ts", "x", "y"),
        "perdido": ("src/g.ts", "x", "y"),
    }
    REGISTRO = {"uno": asesino("pruebas/unidad/almacen.test.ts"),
                "dos": asesino("pruebas/unidad/editor.test.ts"),
                "tres": asesino("pruebas/navegador/entorno/editor.spec.ts", proyecto="chromium"),
                "cuatro": asesino("pruebas/entorno/editor.test.ts"),
                "vacio": {}, "perdido": asesino("pruebas/unidad/no-existe.test.ts")}
    # Sin registro, vacío o con un asesino que ya no está: siempre.
    SIEMPRE = ["nuevo", "vacio", "perdido"]

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="registro-")
        self.registro = os.path.join(self.dir, "m.json")
        with open(self.registro, "w", encoding="utf-8") as fh:
            json.dump(self.REGISTRO, fh)
        self.antes = base.cambiados_desde

    def tearDown(self):
        base.cambiados_desde = self.antes
        subprocess.run(["rm", "-rf", self.dir], check=True)

    def elegir(self, cambios, argv=("--desde", "origin/main")):
        base.cambiados_desde = lambda ref: set(cambios)
        return base.elegir(list(argv), self.M, self.registro)

    def test_sin_desde_todos_o_los_nombrados(self):
        self.assertEqual(base.elegir([], self.M, self.registro), list(self.M))
        self.assertEqual(base.elegir(["dos"], self.M, self.registro), ["dos"])

    def test_sin_cambios_solo_los_que_no_tienen_un_registro_que_sirva(self):
        self.assertEqual(self.elegir(set()), self.SIEMPRE)

    def test_el_fichero_mutado_cambio(self):
        self.assertEqual(self.elegir({"src/a.ts"}), ["uno"] + self.SIEMPRE)

    def test_cambio_la_prueba_que_lo_mato(self):
        self.assertEqual(self.elegir({"pruebas/unidad/editor.test.ts"}), ["dos"] + self.SIEMPRE)
        self.assertEqual(self.elegir({"pruebas/entorno/editor.test.ts"}), ["cuatro"] + self.SIEMPRE)

    def test_cambio_la_prueba_de_navegador_que_lo_mato(self):
        self.assertEqual(self.elegir({"pruebas/navegador/entorno/editor.spec.ts"}),
                         ["tres"] + self.SIEMPRE)

    def test_algo_comun_los_corre_todos(self):
        for comun in ("package-lock.json", "vite.config.ts", "playwright.config.ts",
                      "pruebas/comun/demonio-falso.ts", "pruebas/mutar_demonio.py",
                      "desarrollo/semilla.ts", "pruebas/unidad/maeorg.ts",
                      "pruebas/navegador/comun.ts", "pruebas/datos/id-cliente-kb/README.org"):
            self.assertEqual(self.elegir({comun}), list(self.M), comun)

    def test_cada_entrada_comun_existe(self):
        for g in base.GLOBALES:
            ruta = os.path.join(base.RAIZ, g)
            existe = os.path.exists(ruta) or any(
                f.startswith(os.path.basename(g)) for f in os.listdir(os.path.dirname(ruta)))
            self.assertTrue(existe, g)

    def test_desde_con_nombres_solo_entre_esos(self):
        self.assertEqual(self.elegir({"src/a.ts"}, ["--desde", "x", "uno", "dos"]), ["uno"])

    def test_argumentos_que_no_valen(self):
        for argv in (["--desde"], ["--desde", "--otro"], ["no-existe"]):
            with self.assertRaises(base.Uso, msg=str(argv)):
                base.leer_argumentos(argv, self.M)

    def test_continuar_se_quita_antes(self):
        self.assertEqual(base.quitar_continuar(["a", "--continuar"]), (["a"], True))
        self.assertEqual(base.quitar_continuar(["a"]), (["a"], False))


class Registro(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="registro-")
        self.registro = os.path.join(self.dir, "sub", "m.json")

    def tearDown(self):
        subprocess.run(["rm", "-rf", self.dir], check=True)

    def leer(self):
        return base.leer_registro(self.registro)

    def test_apuntar_y_olvidar(self):
        a = asesino("pruebas/entorno/demonio.test.ts", "g > t")
        base.apuntar_matanzas(self.registro, {"uno": a})
        self.assertEqual(self.leer(), {"uno": a})
        # Un mutante que no sale MUERTO pierde su registro: la siguiente pasada con --desde lo corre.
        base.olvidar_matanza(self.registro, "uno")
        self.assertEqual(self.leer(), {})

    def test_sin_asesino_no_queda_registro(self):
        base.apuntar_matanzas(self.registro, {"uno": asesino("pruebas/unidad/almacen.test.ts")})
        base.apuntar_matanzas(self.registro, {"uno": None})
        self.assertEqual(self.leer(), {})

    def test_un_mutante_por_linea_y_en_orden(self):
        # Por qué: el registro va en el repositorio; así un cambio en uno es una línea del diff.
        base.apuntar_matanzas(self.registro, {"b": asesino("pruebas/unidad/b.test.ts"),
                                              "á": asesino("pruebas/unidad/a.test.ts")})
        with open(self.registro, encoding="utf-8") as fh:
            lineas = fh.read().splitlines()
        self.assertEqual(lineas[0], "{")
        self.assertTrue(lineas[1].startswith('"b": {') and lineas[2].startswith('"á": {'), lineas)
        self.assertEqual(lineas[-1], "}")
        self.assertEqual(len(lineas), 4)

    def test_lo_que_no_es_un_asesino_no_cuenta(self):
        os.makedirs(os.path.dirname(self.registro))
        with open(self.registro, "w", encoding="utf-8") as fh:
            json.dump({"viejo": ["pruebas/unidad/a.test.ts"], "vacio": {}}, fh)
        self.assertEqual(self.leer(), {})

    def test_la_ultima_linea_dice_que_se_corrio_y_como(self):
        M = {"a": ("f", "x", "y"), "b": ("g", "x", "y")}
        for argv, modo in (([], "pasada entera"), (["a"], "nombrados"),
                           (["--desde", "origin/main"], "--desde origin/main"),
                           (["--desde", "origin/main", "a"], "--desde origin/main")):
            self.assertEqual(base.leer_argumentos(argv, M)[2], modo, argv)
        self.assertEqual(base.final([], 1, 336, "nombrados"),
                         "no muertos: [] (1 de 336 mutantes; nombrados)")
        self.assertEqual(base.final(["x"], 336, 336, "pasada entera"),
                         "no muertos: ['x'] (336 de 336 mutantes; pasada entera)")


class MutarOlvida(unittest.TestCase):
    """mutar(), en los dos corredores: un mutante que no sale MUERTO (VIVO, o su fragmento ya no está)
    pierde su registro, y la siguiente pasada con --desde lo corre."""

    def probar(self, modulo, correr_falso):
        dir_ = tempfile.mkdtemp(prefix="mutar-")
        self.addCleanup(subprocess.run, ["rm", "-rf", dir_], check=True)
        registro = os.path.join(dir_, "m.json")
        a = asesino("pruebas/unidad/almacen.test.ts")
        base.escribir_registro(registro, {"vivo": a, "sin fragmento": a})

        def copia():
            d = tempfile.mkdtemp(prefix="copia-", dir=dir_)
            with open(os.path.join(d, "f.txt"), "w", encoding="utf-8") as fh:
                fh.write("uno\n")
            return d

        antes = {k: getattr(modulo, k) for k in ("M", "REGISTRO", "RESULTADOS", "copia", "correr")}
        modulo.M = {"vivo": ("f.txt", "uno", "dos"), "sin fragmento": ("f.txt", "nada", "x")}
        modulo.REGISTRO = registro
        modulo.RESULTADOS = os.path.join(dir_, "r.jsonl")
        modulo.copia = copia
        modulo.correr = correr_falso
        try:
            malos, no_fiable = modulo.mutar(["vivo", "sin fragmento"])
        finally:
            for k, v in antes.items():
                setattr(modulo, k, v)
        self.assertEqual(malos, ["vivo", "sin fragmento"])
        self.assertEqual(no_fiable, [])
        self.assertEqual(base.leer_registro(registro), {})
        self.assertIsNone(base.BASES)  # mutar() la quita al acabar

    def test_mae_org(self):
        self.probar(base, lambda d, *a, **k: ([], []))

    def test_demonio(self):
        import mutar_demonio
        self.probar(mutar_demonio, lambda d, *a, **k: ([], [], []))


class ConfirmarEnMutar(unittest.TestCase):
    """mutar(), en los dos corredores: cada MUERTO se confirma con su correr_suite, sola la prueba
    que lo mató; si sin mutar tampoco pasa, NO FIABLE y nada en el registro."""

    def probar(self, modulo, sin_mutar, quitar_demonios=False):
        dir_ = tempfile.mkdtemp(prefix="mutar-")
        self.addCleanup(subprocess.run, ["rm", "-rf", dir_], check=True)
        registro = os.path.join(dir_, "m.json")
        rel = {"a.txt": "pruebas/unidad/a.test.ts", "b.txt": "pruebas/unidad/b.test.ts"}

        def copia():
            d = tempfile.mkdtemp(prefix="copia-", dir=dir_)
            for f in rel:
                with open(os.path.join(d, f), "w", encoding="utf-8") as fh:
                    fh.write("uno\n")
            return d

        def correr(d, *a, **k):
            fichero = k.get("fichero", a[0] if a else None)
            caidas, errores = matar(d, rel=rel[fichero])
            return (caidas, errores, []) if modulo is not base else (caidas, errores)

        llamadas = []

        def correr_suite(d, suite, *, hilos, fase=None, **filtro):
            llamadas.append((suite, fase, filtro, hilos))
            return sin_mutar((filtro.get("ficheros") or [""])[0])

        claves = ["M", "REGISTRO", "RESULTADOS", "copia", "correr", "correr_suite"]
        if quitar_demonios:
            claves.append("quitar_demonios")
        antes = {k: getattr(modulo, k) for k in claves}
        modulo.M = {"a": ("a.txt", "uno", "dos"), "b": ("b.txt", "uno", "dos")}
        modulo.REGISTRO = registro
        modulo.RESULTADOS = os.path.join(dir_, "r.jsonl")
        modulo.copia = copia
        modulo.correr = correr
        modulo.correr_suite = correr_suite
        if quitar_demonios:
            modulo.quitar_demonios = lambda d, interrumpido=False: []
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                r = modulo.mutar(["a", "b"], trabajos=2)
        finally:
            for k, v in antes.items():
                setattr(modulo, k, v)
        self.assertEqual(sorted(llamadas, key=repr), [
            ("unidad", "confirmar", {"ficheros": [rel[f]], "prueba": "g > t"},
             base.hilos_por_mutante(2)) for f in sorted(rel)])
        return r, base.leer_registro(registro)

    def casos(self, modulo, **k):
        cae = lambda f: base.Veredicto("cae", "unidad (carga)") if "b." in f else (  # noqa: E731
            base.Veredicto("pasa", pasaron={"t"}))
        (malos, no_fiable), registro = self.probar(modulo, cae, **k)
        self.assertEqual(malos, ["b"])
        self.assertEqual(len(no_fiable), 1)
        self.assertEqual(registro, {})
        (malos, no_fiable), registro = self.probar(
            modulo, lambda f: base.Veredicto("pasa", pasaron={"t"}), **k)
        self.assertEqual((malos, no_fiable), ([], []))
        self.assertEqual(sorted(registro), ["a", "b"])

    def test_mae_org(self):
        self.casos(base)

    def test_demonio(self):
        import mutar_demonio
        self.casos(mutar_demonio, quitar_demonios=True)


class EnParalelo(unittest.TestCase):
    """Varios mutantes a la vez: de verdad a la vez, cada uno con sus puertos, el resultado en el orden
    pedido y el registro al día."""

    def test_trabajos(self):
        sin_slurm(self)
        M = {"a": ("f", "x", "y")}
        self.assertEqual(base.leer_argumentos(["--trabajos", "1"], M)[3], 1)
        self.assertEqual(base.leer_argumentos(["--trabajos", "100000"], M)[3], base.nucleos())
        # "²" es un dígito (isdigit) que int() no lee: tiene que ser un error de uso, no ValueError.
        for malo in (["--trabajos"], ["--trabajos", "0"], ["--trabajos", "dos"],
                     ["--trabajos", "²"]):
            with self.assertRaises(base.Uso, msg=str(malo)):
                base.leer_argumentos(malo, M)
        with self.assertRaisesRegex(base.Uso, "dos veces"):
            base.leer_argumentos(["--trabajos", "2", "--trabajos", "3"], M)

    def test_hasta_los_nucleos_de_este_proceso(self):
        sin_slurm(self)
        # Con afinidad (taskset, un cgroup), os.process_cpu_count dice menos que os.cpu_count:
        # cuentan los de este proceso.
        M = {"a": ("f", "x", "y")}
        antes = (getattr(os, "process_cpu_count", None), os.cpu_count)
        os.process_cpu_count, os.cpu_count = (lambda: 3), (lambda: 16)
        try:
            self.assertEqual(base.leer_argumentos(["--trabajos", "8"], M)[3], 3)
            self.assertEqual(base.hilos_por_mutante(1), 3)
            del os.process_cpu_count  # Python de antes de 3.13
            self.assertEqual(base.leer_argumentos(["--trabajos", "8"], M)[3], 8)
        finally:
            if antes[0] is not None:
                os.process_cpu_count = antes[0]
            os.cpu_count = antes[1]

    def test_y_no_mas_de_los_de_slurm(self):
        # Lo menor de la afinidad y SLURM_CPUS_PER_TASK, como desarrollo/recursos.ts: un trabajo de 4
        # núcleos se vio con 3 en su afinidad, y fuera de un cpuset la afinidad es la máquina entera.
        M = {"a": ("f", "x", "y")}
        sin_slurm(self)
        antes = (getattr(os, "process_cpu_count", None), os.cpu_count)
        self.addCleanup(setattr, os, "cpu_count", antes[1])
        if antes[0] is not None:
            self.addCleanup(setattr, os, "process_cpu_count", antes[0])
        os.process_cpu_count = os.cpu_count = (lambda: 16)
        for slurm, esperado in (("2", 2), ("4", 4), ("32", 16), ("0", 16), ("dos", 16), ("", 16)):
            os.environ["SLURM_CPUS_PER_TASK"] = slurm
            self.assertEqual(base.nucleos(), esperado, slurm)
        os.environ["SLURM_CPUS_PER_TASK"] = "4"
        os.process_cpu_count = (lambda: 3)
        self.assertEqual(base.nucleos(), 3)
        self.assertEqual(base.leer_argumentos(["--trabajos", "8"], M)[3], 3)

    def test_nunca_el_mismo_puerto_dos_veces(self):
        # El sistema puede dar el mismo puerto libre dos veces (lo suelta al cerrar): aquí lo da
        # seguro, y puerto_libre tiene que saltárselo.
        dados = iter([5001, 5001, 5002, 5001, 5003])

        class Falso:
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def bind(self, _):
                self.p = next(dados)

            def getsockname(self):
                return ("127.0.0.1", self.p)

        antes = base.socket.socket
        base.socket.socket = lambda *a, **k: Falso()
        base._PUERTOS.clear()
        try:
            puertos = [base.puerto_libre() for _ in range(3)]
        finally:
            base.socket.socket = antes
            base._PUERTOS.clear()
        self.assertEqual(puertos, [5001, 5002, 5003])

    def test_a_la_vez_en_orden_y_con_registro(self):
        import threading
        dir_ = tempfile.mkdtemp(prefix="paralelo-")
        self.addCleanup(subprocess.run, ["rm", "-rf", dir_], check=True)
        registro = os.path.join(dir_, "m.json")
        M = {f"m{i}": ("f.txt", "uno", "dos") for i in range(8)}
        M["sin"] = ("f.txt", "nada", "x")

        def copia():
            d = tempfile.mkdtemp(prefix="copia-", dir=dir_)
            with open(os.path.join(d, "f.txt"), "w", encoding="utf-8") as fh:
                fh.write("uno\n")
            return d

        # Los 8 primeros esperan aquí a los otros 7: con menos de 8 a la vez, la barrera vence y la
        # pasada se para con BrokenBarrierError.
        barrera = threading.Barrier(8, timeout=10)
        cuantos = iter(range(100))
        cerrojo = threading.Lock()

        def correr(d, nombre, fichero, asesino_):
            with cerrojo:
                n = next(cuantos)
            if n < 8:
                barrera.wait()
            with open(os.path.join(d, fichero), encoding="utf-8") as fh:
                self.assertEqual(fh.read(), "dos\n")  # cada copia, con su mutante
            if nombre in ("m1", "m5"):
                return [], []  # VIVO
            return matar(d)

        orden = ["m7", "sin", "m1", "m0", "m2", "m3", "m4", "m5", "m6"]
        malos, _ = base.ejecutar_mutantes(orden, M, registro, copia, correr, 8)
        self.assertEqual(malos, ["sin", "m1", "m5"])
        datos = base.leer_registro(registro)
        self.assertEqual(sorted(datos), ["m0", "m2", "m3", "m4", "m6", "m7"])
        self.assertEqual(datos["m0"], {"suite": "unidad", "fichero": "pruebas/unidad/x.test.ts",
                                       "prueba": "g > t"})
        self.assertEqual(os.listdir(dir_), ["m.json"], "quedan copias")


def matar(d, rel="pruebas/unidad/x.test.ts", mensaje="AssertionError: no"):
    """Deja en `d` el informe de una prueba que cae (para ficheros_que_caen) y lo devuelve como
    caída."""
    with open(os.path.join(d, "vitest-x.json"), "w", encoding="utf-8") as fh:
        json.dump({"testResults": [{"name": os.path.join(d, rel), "assertionResults": [
            {"status": "failed", "ancestorTitles": ["g"], "title": "t",
             "failureMessages": [mensaje]}]}]}, fh)
    return [f"{base.suite_de(rel)} (x)"], []


class EjecutarFalso:
    """En lugar de base.ejecutar: apunta cada llamada (la orden, su entorno y su fase) y escribe el
    informe JSON que toca, con una prueba que pasa, o que cae en las llamadas de `caen` (por su
    número), o que no carga en las de `no_cargan`."""

    def __init__(self, d, caen=(), no_cargan=(), caer=None):
        self.d, self.caen, self.no_cargan, self.llamadas = d, set(caen), set(no_cargan), []
        self.caer = caer  # o, en vez de por número: caer(fase) -> si cae

    def __call__(self, args, cwd, env, plazo, registro=None, fase=None):
        n = len(self.llamadas)
        falla = self.caer(fase) if self.caer else n in self.caen
        no_carga = n in self.no_cargan
        self.llamadas.append((list(args), dict(env), fase, cwd))
        if "vitest" in args:
            salida = next(a.split("=", 1)[1] for a in args if a.startswith("--outputFile"))
            nombre = os.path.join(cwd, "pruebas/unidad/a.test.ts")
            if no_carga:
                datos = {"numTotalTests": 0, "numFailedTests": 0, "success": False,
                         "testResults": [{"name": nombre, "status": "failed",
                                          "message": "Transform failed", "assertionResults": []}]}
            else:
                datos = {"numTotalTests": 1, "numFailedTests": int(falla), "success": not falla,
                         "testResults": [{"name": nombre, "status": "failed" if falla else "passed",
                                          "assertionResults": [{
                                              "status": "failed" if falla else "passed",
                                              "title": "t", "fullName": "t"}]}]}
        else:
            salida = env["PLAYWRIGHT_JSON_OUTPUT_NAME"]
            datos = {"stats": {"expected": int(not falla), "unexpected": int(falla)},
                     "suites": [{"specs": [{"file": "e.spec.ts", "title": "t", "tests": [
                         {"status": "unexpected" if falla else "expected",
                          "projectName": "chromium"}]}]}]}
        with open(salida, "w", encoding="utf-8") as fh:
            json.dump(datos, fh)
        return True

    def ordenes(self):
        return [a for a, *_ in self.llamadas]

    def fases(self):
        return [f for _, _, f, _ in self.llamadas]


class Suites(unittest.TestCase):
    """Lo que corre cada mutante, en los dos corredores, con base.ejecutar de mentira: qué va
    primero, con cuántos hilos, con qué entorno y cuándo la línea base."""

    def setUp(self):
        import mutar_demonio
        self.demonio = mutar_demonio
        self.d = tempfile.mkdtemp(prefix="copia-")
        self.addCleanup(subprocess.run, ["rm", "-rf", self.d], check=True)
        os.makedirs(os.path.join(self.d, "pruebas", "unidad"))
        open(os.path.join(self.d, "pruebas", "unidad", "a.test.ts"), "w").close()
        antes = (base.ejecutar, dict(base.LINEA_BASE), mutar_demonio.quitar_demonios, base.FOTO,
                 base.BASES)
        self.quitar_demonios = mutar_demonio.quitar_demonios
        base.LINEA_BASE.clear()
        # Sin Docker: quitar_demonios no tiene nada que quitar.
        mutar_demonio.quitar_demonios = lambda d, interrumpido=False: []

        def restaurar():
            base.ejecutar = antes[0]
            base.LINEA_BASE.clear()
            base.LINEA_BASE.update(antes[1])
            mutar_demonio.quitar_demonios = antes[2]
            base.FOTO = antes[3]
            base.BASES = antes[4]
        self.addCleanup(restaurar)

    def falso(self, caen=(), no_cargan=(), modulo=None, caer=None):
        """base.ejecutar de mentira, y unas Bases con copias sin mutar de verdad (directorios)."""
        base.ejecutar = EjecutarFalso(self.d, caen, no_cargan, caer)
        modulo = modulo or base

        def copia():
            d = tempfile.mkdtemp(prefix="base-", dir=self.d)
            os.makedirs(os.path.join(d, "pruebas", "unidad"))
            return d

        base.LINEA_BASE.clear()
        if modulo is base:
            correr_base = lambda d, s: base.correr_suite(d, s, hilos=3, fase=f"base:{s}")  # noqa
        else:
            correr_base = lambda d, s: modulo.correr_suite(d, s, hilos=3, fase=f"base:{s}")  # noqa
        base.BASES = base.Bases(copia, correr_base)
        return base.ejecutar

    def correr_mae_org(self, asesino_=None, **k):
        return base.correr(self.d, "src/x.ts", asesino_, **k)

    def correr_demonio(self, asesino_=None, siembra_mutada=False, **k):
        return self.demonio.correr(self.d, siembra_mutada, "src/x.ts", asesino_, **k)[:2]

    def test_primero_la_prueba_que_lo_mato_de_cualquier_suite(self):
        # La del registro va primero, sola y filtrada por su nombre, sea de la suite que sea (antes,
        # solo las unitarias). Antes, solo la línea base de SU suite.
        casos = (
            ("mae-org", self.correr_mae_org, base,
             asesino("pruebas/unidad/a.test.ts", "g > t"), ["base:unidad", "asesino"]),
            ("mae-org", self.correr_mae_org, base,
             asesino("pruebas/navegador/vista.spec.ts", "p", proyecto="firefox"),
             ["base:navegador", "asesino"]),
            ("demonio", self.correr_demonio, self.demonio,
             asesino("pruebas/entorno/editor.test.ts", "g > t"), ["base:entorno", "asesino"]),
            ("demonio", self.correr_demonio, self.demonio,
             asesino("pruebas/navegador/entorno/editor.spec.ts", "p", proyecto="chromium"),
             ["base:navegador", "asesino"]))
        for nombre, correr, modulo, a, fases in casos:
            e = self.falso(caen={1}, modulo=modulo)
            caidas, errores = correr(a, hilos=1)
            self.assertEqual(e.fases(), fases, (nombre, a))
            self.assertTrue(caidas and not errores, (nombre, a))
            orden = e.ordenes()[1]
            self.assertIn(a["fichero"], orden, (nombre, orden))
            if a["suite"] == "navegador":
                self.assertEqual(orden[orden.index("-g") + 1], base.patron("p", exacto=False))
                self.assertIn(f"--project={a['proyecto']}", orden)
            else:
                self.assertEqual(orden[orden.index("-t") + 1], base.patron("g > t"))
            if a["suite"] in ("entorno", "navegador") and modulo is self.demonio:
                # Con su demonio de usar y tirar.
                self.assertTrue(orden[0].endswith("scripts/entorno.sh"), orden)
                self.assertEqual(orden[1], "pruebas")

    def test_si_la_prueba_del_registro_no_cae_siguen_todas_las_suites(self):
        # Lo que nunca puede pasar: que correr primero la del registro haga de un VIVO un MUERTO o
        # se salte una suite. Si no cae, el mutante pasa por todas, como sin registro.
        for nombre, correr, modulo, suites in (
                ("mae-org", self.correr_mae_org, base, ["unidad", "navegador"]),
                ("demonio", self.correr_demonio, self.demonio, ["unidad", "entorno", "navegador"])):
            e = self.falso(modulo=modulo)
            caidas, errores = correr(asesino("pruebas/unidad/a.test.ts"), hilos=1)
            self.assertEqual((caidas, errores), ([], []), nombre)
            fases = [f for f in e.fases() if not f.startswith("base:")]
            self.assertEqual(fases, ["asesino", "relacionadas", *suites], nombre)

    def test_nunca_vivo_sin_todas_las_suites(self):
        # Una suite que no pasa entera (aquí, con una prueba de sin mutar que falta) acaba ahí, y no
        # hay VIVO: solo sin caídas ni errores tras la última, y con la línea base de cada una.
        for nombre, modulo in (("mae-org", base), ("demonio", self.demonio)):
            for i in range(len(modulo.SUITES)):
                self.falso(modulo=modulo)
                for s in modulo.SUITES:
                    base.fijar_base(s, {"t"})
                    base.BASES.hechas[s] = True
                llamadas = []

                def correr_suite(d, s, i=i, **k):
                    llamadas.append(s)
                    return base.Veredicto("pasa", pasaron={"otra"} if len(llamadas) - 1 == i
                                          else {"t"})

                caidas, errores = base.suites_enteras(self.d, modulo.SUITES, correr_suite)
                self.assertEqual(caidas, [], (nombre, i))
                self.assertTrue(errores and "no pasaron 1" in errores[0], (nombre, i, errores))
                self.assertEqual(llamadas, list(modulo.SUITES[:i + 1]), (nombre, i))
            # Y con todas bien, todas corren.
            llamadas = []
            self.assertEqual(base.suites_enteras(
                self.d, modulo.SUITES,
                lambda d, s, **k: llamadas.append(s) or base.Veredicto("pasa", pasaron={"t"})),
                ([], []))
            self.assertEqual(llamadas, list(modulo.SUITES))

    def test_un_mutante_que_no_carga_es_no_viable(self):
        for nombre, correr, modulo in (("mae-org", self.correr_mae_org, base),
                                       ("demonio", self.correr_demonio, self.demonio)):
            e = self.falso(no_cargan={2}, modulo=modulo)  # base:unidad, relacionadas, unidad
            caidas, errores = correr(hilos=1)
            self.assertEqual(caidas, [], nombre)
            self.assertTrue(errores[0].startswith(base.PREFIJO_NO_VIABLE), (nombre, errores))
            self.assertEqual(e.fases(), ["base:unidad", "relacionadas", "unidad"], nombre)

    def test_la_linea_base_una_vez_por_pasada_y_solo_de_las_suites_que_hacen_falta(self):
        # Tres mutantes que mueren en las unitarias: solo la línea base de las unitarias, una vez.
        unidad = []

        def caer(fase):
            if fase == "unidad":
                unidad.append(1)
                return len(unidad) <= 3
            return False

        e = self.falso(caer=caer)
        for _ in range(3):
            caidas, _ = self.correr_mae_org(hilos=1)
            self.assertTrue(caidas)
        self.assertEqual([f for f in e.fases() if f.startswith("base:")], ["base:unidad"])
        # Uno que llega al navegador: entonces, la del navegador, también una vez.
        self.correr_mae_org(hilos=1)
        self.correr_mae_org(hilos=1)
        self.assertEqual([f for f in e.fases() if f.startswith("base:")],
                         ["base:unidad", "base:navegador"])
        # Y la línea base corre en una copia sin mutar, no en la del mutante.
        for _, _, fase, cwd in e.llamadas:
            self.assertEqual(fase.startswith("base:"), cwd != self.d, (fase, cwd))

    def test_una_linea_base_que_no_pasa_para_la_pasada(self):
        e = self.falso(caen={0})
        with self.assertRaisesRegex(base.SinBase, "sin mutar no pasa unidad"):
            self.correr_mae_org(hilos=1)
        # Y el siguiente no la vuelve a correr: ya se sabe.
        with self.assertRaises(base.SinBase):
            self.correr_mae_org(hilos=1)
        self.assertEqual(e.fases(), ["base:unidad"])

    def test_una_prueba_del_registro_que_ya_no_casa_se_avisa_y_siguen_las_suites(self):
        base._MEDIDA.avisos = []
        self.addCleanup(lambda: setattr(base._MEDIDA, "avisos", None))
        self.falso()

        def correr_suite(d, s, fase=None, **k):
            if fase == "asesino":
                return base.Veredicto("vacia", s)
            return base.Veredicto("pasa", pasaron={"t"})

        base.fijar_base("unidad", {"t"})
        base.BASES.hechas["unidad"] = True
        self.assertEqual(base.asesino_primero(self.d, asesino("pruebas/unidad/a.test.ts", "viejo"),
                                              correr_suite), [])
        self.assertEqual(len(base._MEDIDA.avisos), 1)
        self.assertIn("ya no está", base._MEDIDA.avisos[0])

    def test_cada_vitest_y_cada_playwright_con_sus_hilos(self):
        for nombre, correr, modulo, cuantas in (("mae-org", self.correr_mae_org, base, 6),
                                                ("demonio", self.correr_demonio, self.demonio, 8)):
            e = self.falso(modulo=modulo)
            self.assertEqual(correr(asesino("pruebas/unidad/a.test.ts"), hilos=3), ([], []), nombre)
            # Todas corrieron: bases, asesino, relacionadas, unidad, (entorno,) navegador.
            self.assertEqual(len(e.llamadas), cuantas, nombre)
            for orden, env, fase, cwd in e.llamadas:
                # Y la caché de Vite, de la copia: en node_modules/.vite se pisarían.
                self.assertEqual(env.get("MAE_WEB_VITE_CACHE"),
                                 os.path.join(cwd, ".cache", "vite"), (nombre, orden))
            for orden in e.ordenes():
                esperado = "--maxWorkers=3" if "vitest" in orden else "--workers=3"
                self.assertTrue("vitest" in orden or "playwright" in orden, orden)
                self.assertIn(esperado, orden, (nombre, orden))

    def test_la_siembra_en_el_entorno_de_cada_llamada_y_no_en_el_del_proceso(self):
        base.FOTO = os.path.join(self.d, "foto")
        semilla = os.path.join(base.FOTO, "desarrollo", "semilla.ts")
        antes = os.environ.get("MAE_WEB_SEMILLA")
        os.environ["MAE_WEB_SEMILLA"] = "/la/del/proceso.ts"
        try:
            proceso = dict(os.environ)
            e = self.falso(modulo=self.demonio)
            self.correr_demonio(hilos=1)
            self.assertEqual(len(e.llamadas), 7)
            for orden, env, *_ in e.llamadas:
                self.assertEqual(env.get("MAE_WEB_SEMILLA"), semilla, orden)
            self.assertEqual(dict(os.environ), proceso)
            # Un mutante de la propia siembra: la de su copia (entorno.sh, sin MAE_WEB_SEMILLA); su
            # línea base, la del árbol sin mutar.
            e = self.falso(modulo=self.demonio)
            self.correr_demonio(siembra_mutada=True, hilos=1)
            self.assertEqual(len(e.llamadas), 7)
            for orden, env, fase, _ in e.llamadas:
                if fase.startswith("base:"):
                    self.assertEqual(env.get("MAE_WEB_SEMILLA"), semilla, orden)
                else:
                    self.assertNotIn("MAE_WEB_SEMILLA", env, orden)
            self.assertEqual(dict(os.environ), proceso)
        finally:
            if antes is None:
                os.environ.pop("MAE_WEB_SEMILLA", None)
            else:
                os.environ["MAE_WEB_SEMILLA"] = antes

    def test_quitar_demonios_no_imprime_y_devuelve_el_aviso(self):
        import contextlib
        import io

        class R:
            def __init__(self, returncode=0, stdout="", stderr=""):
                self.returncode, self.stdout, self.stderr = returncode, stdout, stderr

        prefijo = "mae-web-" + hashlib.sha256(
            os.path.normpath(self.d).encode()).hexdigest()[:8] + "-pruebas-"

        def run(args, **k):
            if args[1:3] == ["ps", "-a"]:
                return R(stdout=prefijo + "x\n")
            if args[1] == "rm":
                return R(returncode=1, stderr="no")
            return R()

        antes = self.demonio.subprocess.run
        self.demonio.subprocess.run = run
        salida = io.StringIO()
        try:
            with contextlib.redirect_stdout(salida):
                avisos = self.quitar_demonios(self.d)
        finally:
            self.demonio.subprocess.run = antes
        self.assertEqual(salida.getvalue(), "")
        self.assertEqual(len(avisos), 1)
        self.assertIn(prefijo + "x", avisos[0])


class MismaPrueba(unittest.TestCase):
    def test_suite_fichero_prueba_y_navegador(self):
        a = asesino("pruebas/navegador/entorno/editor.spec.ts", "x", proyecto="chromium")
        self.assertTrue(base.misma_prueba(a, dict(a)))
        # Sin suite, la de su fichero.
        self.assertTrue(base.misma_prueba(a, {k: v for k, v in a.items() if k != "suite"}))
        self.assertFalse(base.misma_prueba(a, dict(a, proyecto="firefox")))
        self.assertFalse(base.misma_prueba(a, dict(a, prueba="y")))
        self.assertFalse(base.misma_prueba(a, dict(a, fichero="pruebas/navegador/otra.spec.ts")))
        self.assertFalse(base.misma_prueba(a, None))
        self.assertFalse(base.misma_prueba(None, None))


class Mutantes(unittest.TestCase):
    """ejecutar_mutantes: el registro llega a correr_fn, los veredictos, los resultados en el acto,
    --continuar y el resumen."""

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="mutantes-")
        self.addCleanup(subprocess.run, ["rm", "-rf", self.dir], check=True)
        self.registro = os.path.join(self.dir, "m.json")
        self.resultados = os.path.join(self.dir, "r", "resultados.jsonl")
        self.M = {f"m{i}": ("f.txt", "uno", "dos") for i in range(6)}
        antes = base.HUELLA
        base.HUELLA = "h1"
        self.addCleanup(setattr, base, "HUELLA", antes)

    def copia(self):
        d = tempfile.mkdtemp(prefix="copia-", dir=self.dir)
        with open(os.path.join(d, "f.txt"), "w", encoding="utf-8") as fh:
            fh.write("uno\n")
        return d

    def pasar(self, correr, elegidos=None, trabajos=2, continuar=False, M=None, confirmar=None):
        salida = io.StringIO()
        M = M or self.M
        with contextlib.redirect_stdout(salida):
            r = base.ejecutar_mutantes(elegidos or list(M), M, self.registro, self.copia, correr,
                                       trabajos, resultados=self.resultados, lista="x",
                                       continuar=continuar, confirmar_fn=confirmar)
        return r, salida.getvalue()

    def filas(self, tipo="mutante"):
        with open(self.resultados, encoding="utf-8") as fh:
            return [r for r in map(json.loads, fh) if r["tipo"] == tipo]

    def test_el_registro_llega_a_correr_fn(self):
        a = asesino("pruebas/unidad/almacen.test.ts")
        base.escribir_registro(self.registro, {"m0": a, "m2": asesino("pruebas/unidad/no.test.ts")})
        vistos = {}

        def correr(d, nombre, fichero, asesino_):
            vistos[nombre] = asesino_
            return matar(d)

        (_, _), salida = self.pasar(correr, ["m0", "m1", "m2"])
        # El que existe, sí; el que ya no está, no (y se avisa: no es un error).
        self.assertEqual(vistos, {"m0": a, "m1": None, "m2": None})
        self.assertIn("aviso: m2: el registro nombra 'pruebas/unidad/no.test.ts', que ya no está",
                      salida)
        self.assertEqual({f["nombre"]: f["registro"] for f in self.filas()},
                         {"m0": "usado", "m1": "sin", "m2": "caducado"})

    def test_una_linea_de_resultados_por_mutante_en_cuanto_se_sabe(self):
        import threading
        visto = []
        m1_listo = threading.Event()

        def correr(d, nombre, fichero, asesino_):
            if nombre == "m1":
                # m0 ya acabó: su línea tiene que estar ya en el fichero, antes de que acabe m1.
                limite = time.monotonic() + 5
                while time.monotonic() < limite:
                    if os.path.exists(self.resultados) and any(
                            f["nombre"] == "m0" for f in self.filas()):
                        break
                    time.sleep(0.01)
                visto.append([f["nombre"] for f in self.filas()])
                m1_listo.set()
                return [], []
            return matar(d, mensaje="AssertionError: 1 ≠ 2\n" + "\n".join(map(str, range(9))))

        self.pasar(correr, ["m0", "m1"], trabajos=1)
        self.assertEqual(visto, [["m0"]])
        m0, m1 = self.filas()
        self.assertEqual((m0["resultado"], m1["resultado"]), ("MUERTO", "VIVO"))
        self.assertEqual(m0["asesino"], {"suite": "unidad", "fichero": "pruebas/unidad/x.test.ts",
                                         "prueba": "g > t"})
        self.assertEqual(m0["mensaje"], "AssertionError: 1 ≠ 2\n0\n1\n2\n3")  # las 5 primeras
        self.assertEqual(m1["asesino"], None)
        for f in (m0, m1):
            self.assertEqual((f["lista"], f["huella"]), ("x", "h1"))
            self.assertEqual(f["fases"][0]["fase"], "copia")
            self.assertGreaterEqual(f["total_s"], 0)

    def test_un_mensaje_con_un_sustituto_suelto_se_escribe(self):
        # Por qué: el mensaje de una prueba de sustitutos (posiciones.test.ts) llevaba uno suelto, y
        # escribir su línea en UTF-8 paraba la pasada entera.
        try:
            self.pasar(lambda d, n, f, a: matar(d, rel="pruebas/unidad/x\udc80.test.ts",
                                               mensaje="esperaba \ud800"), ["m0"])
        except UnicodeEncodeError as e:
            self.fail(f"la pasada se para: {e}")
        m0 = self.filas()[0]
        self.assertEqual(m0["mensaje"], "esperaba \ud800")
        self.assertEqual(base.leer_registro(self.registro)["m0"]["fichero"],
                         "pruebas/unidad/x\udc80.test.ts")

    def test_las_fases_de_cada_mutante_con_sus_segundos(self):
        def correr(d, nombre, fichero, asesino_):
            base._medir("unidad", 1.5, 0)
            base._medir("navegador", 2.25, 0)
            return [], []

        self.pasar(correr, ["m0"])
        self.assertEqual([(f["fase"], f["s"]) for f in self.filas()[0]["fases"][1:]],
                         [("unidad", 1.5), ("navegador", 2.25)])

    def test_los_veredictos_aparte(self):
        def correr(d, nombre, fichero, asesino_):
            return {"m0": lambda: matar(d),
                    "m1": lambda: ([], []),
                    "m2": lambda: ([], [base.PREFIJO_NO_VIABLE + "unidad (no carga)"]),
                    "m3": lambda: ([], ["navegador (colgada)"])}[nombre]()

        M = dict(self.M, m4=("f.txt", "nada", "x"))
        (malos, _), salida = self.pasar(correr, ["m0", "m1", "m2", "m3", "m4"], M=M)
        self.assertEqual({f["nombre"]: f["resultado"] for f in self.filas()},
                         {"m0": "MUERTO", "m1": "VIVO", "m2": "NO VIABLE", "m3": "ERROR",
                          "m4": "FRAGMENTO"})
        self.assertEqual(malos, ["m1", "m2", "m3", "m4"])  # solo MUERTO cuenta como cazado
        self.assertEqual(list(base.leer_registro(self.registro)), ["m0"])

    def test_sin_resultado_se_repite_una_vez(self):
        # El núcleo mata un proceso (aquí, una orden que muere por una señal) mientras corre m0, que
        # sale MUERTO: no vale; se repite, y la segunda vez dice lo de verdad. m1, dos veces: SIN
        # RESULTADO, y no cuenta como cazado.
        veces = {}

        def correr(d, nombre, fichero, asesino_):
            veces[nombre] = veces.get(nombre, 0) + 1
            if nombre == "m1" or veces[nombre] == 1:
                base._medir("unidad", 0.1, -9)
            return matar(d)

        (malos, _), salida = self.pasar(correr, ["m0", "m1"], trabajos=1)
        self.assertEqual(veces, {"m0": 2, "m1": 2})
        filas = {f["nombre"]: f for f in self.filas()}
        self.assertEqual((filas["m0"]["resultado"], filas["m0"]["intentos"]), ("MUERTO", 2))
        self.assertEqual((filas["m1"]["resultado"], filas["m1"]["intentos"]),
                         ("SIN RESULTADO", 2))
        self.assertEqual(malos, ["m1"])
        self.assertEqual(list(base.leer_registro(self.registro)), ["m0"])
        self.assertIn("aviso: m0: sin resultado", salida)

    def test_un_vivo_no_se_repite_aunque_muera_un_proceso(self):
        # Un VIVO pasó todo lo de sin mutar: un proceso matado no lo puede dar.
        veces = []

        def correr(d, nombre, fichero, asesino_):
            veces.append(nombre)
            base._medir("unidad", 0.1, -9)
            return [], []

        (malos, _), _ = self.pasar(correr, ["m0"])
        self.assertEqual(veces, ["m0"])
        self.assertEqual(self.filas()[0]["resultado"], "VIVO")

    def test_continuar_se_salta_lo_que_ya_tiene_veredicto_final_con_el_mismo_arbol(self):
        def todos_mueren(d, nombre, fichero, asesino_):
            return matar(d) if nombre != "m2" else ([], ["unidad"])

        self.pasar(todos_mueren, ["m0", "m1", "m2"])
        corridos = []

        def correr(d, nombre, fichero, asesino_):
            corridos.append(nombre)
            return matar(d)

        # Mismo árbol: m0 y m1 (MUERTO) se saltan; m2 (ERROR, no es final) y m3 (nuevo) corren.
        (malos, _), salida = self.pasar(correr, ["m0", "m1", "m2", "m3"], continuar=True)
        self.assertEqual(sorted(corridos), ["m2", "m3"])
        self.assertIn("--continuar: 2 de 4", salida)
        # Sin --continuar, todos.
        corridos.clear()
        self.pasar(correr, ["m0", "m1"])
        self.assertEqual(sorted(corridos), ["m0", "m1"])
        # Otro árbol (otra huella), o otra entrada del mutante: nada se salta.
        corridos.clear()
        base.HUELLA = "h2"
        self.pasar(correr, ["m0", "m1"], continuar=True)
        self.assertEqual(sorted(corridos), ["m0", "m1"])
        base.HUELLA = "h1"
        corridos.clear()
        M = dict(self.M, m0=("f.txt", "uno", "tres"))
        self.pasar(correr, ["m0", "m1"], continuar=True, M=M)
        self.assertEqual(corridos, ["m0"])

    def test_continuar_cuenta_los_saltados_que_no_salieron_muertos(self):
        self.pasar(lambda d, n, f, a: ([], []), ["m0"])  # VIVO
        (malos, _), _ = self.pasar(lambda d, n, f, a: matar(d), ["m0", "m1"], continuar=True)
        self.assertEqual(malos, ["m0"])

    def test_una_linea_a_medias_no_rompe_continuar(self):
        self.pasar(lambda d, n, f, a: matar(d), ["m0"])
        with open(self.resultados, "a", encoding="utf-8") as fh:
            fh.write('{"tipo": "mutante", "nombre": "m1", "resul')
        corridos = []
        self.pasar(lambda d, n, f, a: corridos.append(n) or matar(d), ["m0", "m1"], continuar=True)
        self.assertEqual(corridos, ["m1"])

    def test_el_resumen_dice_los_mas_lentos_y_el_tiempo_por_fase(self):
        filas = [{"nombre": f"m{i}", "resultado": "MUERTO", "total_s": float(i),
                  "fases": [{"fase": "unidad", "s": 1.0}, {"fase": "entorno", "s": float(i)}]}
                 for i in range(12)]
        lineas = base.resumen(filas)
        self.assertEqual(lineas[0], "los 10 más lentos:")
        self.assertIn("m11", lineas[1])
        self.assertIn("m2", lineas[10])
        self.assertEqual(len(lineas), 12)
        self.assertEqual(lineas[-1], "tiempo por fase: entorno 66 s, unidad 12 s")
        # Y sale al final de la pasada.
        (_, _), salida = self.pasar(lambda d, n, f, a: matar(d), ["m0"])
        self.assertIn("los 1 más lentos:", salida)
        self.assertIn("tiempo por fase: copia", salida)

    def test_los_muerto_solo_al_final_y_los_vivo_en_seguida(self):
        # Mientras corre el último, lo que hay en el registro es lo que dejaría un SIGKILL ahí: ningún
        # MUERTO de esta pasada, y el VIVO ya sin el suyo (si no, --desde se lo saltaría).
        base.escribir_registro(self.registro, {"m1": asesino("pruebas/unidad/almacen.test.ts")})
        visto = []

        def correr(d, nombre, fichero, asesino_):
            if nombre == "m1":
                return [], []  # VIVO
            if nombre == "m3":
                # El principal recoge lo de m0..m2 a su paso: se espera a que haya recogido m1.
                limite = time.monotonic() + 5
                while "m1" in base.leer_registro(self.registro) and time.monotonic() < limite:
                    time.sleep(0.01)
                visto.append(base.leer_registro(self.registro))
            return matar(d)

        M = {n: self.M[n] for n in ("m0", "m1", "m2", "m3")}
        self.pasar(correr, list(M), trabajos=1, M=M)
        self.assertEqual(visto, [{}])
        self.assertEqual(sorted(base.leer_registro(self.registro)), ["m0", "m2", "m3"])

    def test_parada_a_medias_no_deja_muertos(self):
        def correr(d, nombre, fichero, asesino_):
            if nombre == "m2":
                # Primero, que el principal haya recogido m0 y m1 (si no, el orden de as_completed
                # podría darle antes este fallo).
                limite = time.monotonic() + 5
                while time.monotonic() < limite and not (
                        os.path.exists(self.resultados) and len(self.filas()) == 2):
                    time.sleep(0.01)
                raise KeyboardInterrupt()
            return matar(d)

        M = {n: self.M[n] for n in ("m0", "m1", "m2", "m3")}
        with self.assertRaises(KeyboardInterrupt):
            self.pasar(correr, list(M), trabajos=1, M=M)
        self.assertEqual(base.leer_registro(self.registro), {})
        # Pero sus resultados sí quedaron, para --continuar.
        self.assertEqual([f["nombre"] for f in self.filas()], ["m0", "m1"])

    # La confirmación de la prueba del registro, a la vez que corre el mutante (SUITES_ADELANTADAS).
    ENTORNO = "pruebas/entorno/cliente-c.test.ts"  # tiene que existir (asesino_vale)

    def adelantada(self, rel_que_mata, sin_mutar, registro=None, vivo=False):
        """Un mutante con `registro` (por omisión, la prueba ENTORNO) en el registro, que mata
        `rel_que_mata` (o nadie, con `vivo`); `sin_mutar(quien)` -> Veredicto de su confirmación.
        (fila, no_fiable, confirmadas en orden, si la del registro empezó antes de que el mutante
        acabara)."""
        base.escribir_registro(self.registro, {"m0": registro or asesino(self.ENTORNO, "g > t")})
        empezo = threading.Event()
        confirmadas = []

        def correr(d, nombre, fichero, asesino_):
            # El mutante no acaba hasta que la confirmación del registro ha empezado (o 5 s).
            antes = empezo.wait(5)
            correr.a_la_vez = antes
            if not os.path.isdir(d):
                return [], ["la copia del mutante ya no está"]
            return ([], []) if vivo else matar(d, rel=rel_que_mata)

        def confirmar(d, quien):
            # Sin mutar: en otra copia, no en la del mutante.
            with open(os.path.join(d, "f.txt"), encoding="utf-8") as fh:
                self.assertEqual(fh.read(), "uno\n")
            confirmadas.append(quien["fichero"])
            empezo.set()
            return sin_mutar(quien)

        M = {"m0": self.M["m0"]}
        (malos, no_fiable), _ = self.pasar(correr, ["m0"], trabajos=1, M=M, confirmar=confirmar)
        return self.filas()[0], no_fiable, confirmadas, correr.a_la_vez

    def test_la_del_registro_del_entorno_se_confirma_a_la_vez(self):
        # Por qué: una prueba de navegador o del entorno que cae espera el plazo de su aserción (30
        # s); su confirmación, sin mutar, no tiene por qué esperar a que acabe.
        pasa = lambda q: base.Veredicto("pasa", pasaron={"t"})  # noqa: E731
        fila, no_fiable, confirmadas, a_la_vez = self.adelantada(self.ENTORNO, pasa)
        self.assertTrue(a_la_vez)
        self.assertEqual((fila["resultado"], no_fiable), ("MUERTO", []))
        self.assertEqual(confirmadas, [self.ENTORNO])  # una sola vez: la adelantada vale
        self.assertIn("copia:confirmar", [f["fase"] for f in fila["fases"]])

    def test_la_adelantada_que_no_pasa_sin_mutar_no_vale(self):
        cae = lambda q: base.Veredicto("cae", "entorno (carga)")  # noqa: E731
        fila, no_fiable, confirmadas, a_la_vez = self.adelantada(self.ENTORNO, cae)
        self.assertTrue(a_la_vez)
        self.assertEqual(fila["resultado"], "SIN RESULTADO")
        self.assertEqual(len(no_fiable), 1)
        self.assertEqual(confirmadas, [self.ENTORNO])
        self.assertEqual(base.leer_registro(self.registro), {})  # no salió MUERTO: lo pierde

    def test_si_lo_mata_otra_la_adelantada_no_cuenta(self):
        # La del registro tampoco pasa sin mutar, pero no es la que lo mató: no cuenta (se dice que
        # se descartó), y se confirma la que lo mató.
        otra = "pruebas/unidad/x.test.ts"
        sin_mutar = lambda q: base.Veredicto(  # noqa: E731
            "pasa", pasaron={"t"}) if q["fichero"] == otra else base.Veredicto("cae", "entorno")
        fila, no_fiable, confirmadas, _ = self.adelantada(otra, sin_mutar)
        self.assertEqual((fila["resultado"], no_fiable), ("MUERTO", []))
        self.assertEqual(confirmadas, [self.ENTORNO, otra])
        self.assertEqual(fila["asesino"]["fichero"], otra)
        fases = [f["fase"] for f in fila["fases"]]
        self.assertIn("copia:confirmar:descartada", fases)
        self.assertIn("copia:confirmar", fases)

    def test_un_vivo_con_la_adelantada_sigue_vivo(self):
        cae = lambda q: base.Veredicto("cae", "entorno")  # noqa: E731
        fila, no_fiable, confirmadas, _ = self.adelantada(self.ENTORNO, cae, vivo=True)
        self.assertEqual((fila["resultado"], no_fiable), ("VIVO", []))
        self.assertEqual(confirmadas, [self.ENTORNO])
        self.assertEqual(base.leer_registro(self.registro), {})

    def test_la_del_registro_unitaria_se_confirma_despues(self):
        # Una unitaria tarda 1 o 2 s: adelantarla no ganó nada medible (SUITES_ADELANTADAS).
        unitaria = "pruebas/unidad/almacen.test.ts"  # existe (asesino_vale)
        pasa = lambda q: base.Veredicto("pasa", pasaron={"t"})  # noqa: E731
        fila, _, confirmadas, a_la_vez = self.adelantada(
            unitaria, pasa, registro=asesino(unitaria, "g > t"))
        self.assertFalse(a_la_vez)
        self.assertEqual(fila["resultado"], "MUERTO")
        self.assertEqual(confirmadas, [unitaria])

    def test_la_adelantada_espera_a_la_linea_base_de_su_suite(self):
        # Como asesino_primero: la línea base corre casi sin carga, y nada de su suite antes.
        orden = []

        class BasesFalsas:
            tiempos = {}

            def asegurar(self, suite):
                time.sleep(0.2)
                orden.append(("base", suite))

        antes, base.BASES = base.BASES, BasesFalsas()
        self.addCleanup(setattr, base, "BASES", antes)
        base.escribir_registro(self.registro, {"m0": asesino(self.ENTORNO, "g > t")})

        def confirmar(d, quien):
            orden.append(("confirmar", quien["fichero"]))
            return base.Veredicto("pasa", pasaron={"t"})

        self.pasar(lambda d, *a: matar(d, rel=self.ENTORNO), ["m0"], trabajos=1,
                   M={"m0": self.M["m0"]}, confirmar=confirmar)
        self.assertEqual(orden, [("base", "entorno"), ("confirmar", self.ENTORNO)])

    def test_si_el_mutante_se_cae_la_adelantada_acaba_antes(self):
        # Sin procesos sueltos: la excepción sale cuando la confirmación adelantada ha acabado.
        base.escribir_registro(self.registro, {"m0": asesino(self.ENTORNO, "g > t")})
        confirmadas = []

        def confirmar(d, quien):
            time.sleep(0.3)
            confirmadas.append(quien["fichero"])
            return base.Veredicto("pasa", pasaron={"t"})

        def correr(d, *a):
            raise RuntimeError("roto")

        with self.assertRaises(RuntimeError):
            self.pasar(correr, ["m0"], trabajos=1, M={"m0": self.M["m0"]}, confirmar=confirmar)
        self.assertEqual(confirmadas, [self.ENTORNO])

    def test_una_muerte_que_tampoco_pasa_sin_mutar_no_vale(self):
        # Por qué: con la máquina cargada, una prueba con plazos cae sin que el mutante tenga que ver,
        # y un VIVO sale MUERTO. La línea base sola no lo ve (corre al empezar, casi sin carga). Aquí,
        # la carga se simula: la prueba que mató a m1 también cae sin mutar, y la de m2 se cuelga. De
        # m3 no se sabe qué prueba lo mató. Ninguno de los tres vale, ni se repite (la pasada ya no
        # es fiable), y el registro no apunta ningún MUERTO de esta pasada, ni el de m0, confirmado.
        antes = {"m0": asesino("pruebas/unidad/almacen.test.ts")}
        base.escribir_registro(self.registro, antes)
        rel = {"m0": "pruebas/unidad/x.test.ts", "m1": "pruebas/unidad/carga.test.ts",
               "m2": "pruebas/unidad/cuelga.test.ts"}
        sin_mutar = {"pruebas/unidad/x.test.ts": base.Veredicto("pasa", pasaron={"t"}),
                     "pruebas/unidad/carga.test.ts": base.Veredicto("cae", "unidad (carga › t)"),
                     "pruebas/unidad/cuelga.test.ts": base.Veredicto("colgada", "unidad")}
        veces, confirmadas = {}, []

        def correr(d, nombre, fichero, asesino_):
            veces[nombre] = veces.get(nombre, 0) + 1
            if nombre == "m3":
                return ["unidad (x)"], []  # cae, pero sin informe: no se sabe qué prueba
            return matar(d, rel=rel[nombre])

        def confirmar(d, quien):
            ruta = os.path.join(d, "f.txt")
            texto = open(ruta, encoding="utf-8").read() if os.path.exists(ruta) else None
            confirmadas.append((quien["fichero"], quien["prueba"], texto))
            return sin_mutar[quien["fichero"]]

        M = {n: self.M[n] for n in ("m0", "m1", "m2", "m3")}
        (malos, no_fiable), salida = self.pasar(correr, list(M), trabajos=1, M=M,
                                                confirmar=confirmar)
        filas = {f["nombre"]: f for f in self.filas()}
        self.assertEqual({n: (f["resultado"], f["intentos"]) for n, f in filas.items()},
                         {"m0": ("MUERTO", 1), "m1": ("SIN RESULTADO", 1),
                          "m2": ("SIN RESULTADO", 1), "m3": ("SIN RESULTADO", 1)})
        self.assertEqual(veces, {"m0": 1, "m1": 1, "m2": 1, "m3": 1})
        # La prueba que lo mató, en otra copia, sin mutar.
        self.assertEqual(confirmadas, [(rel[n], "g > t", "uno\n") for n in ("m0", "m1", "m2")])
        self.assertIn("copia:confirmar", [f["fase"] for f in filas["m0"]["fases"]])
        self.assertEqual(malos, ["m1", "m2", "m3"])
        self.assertEqual([m.split(":")[0] for m in no_fiable], ["m1", "m2", "m3"])
        self.assertIn("carga.test.ts › g > t tampoco pasa (cae", no_fiable[0])
        self.assertIn("(colgada", no_fiable[1])
        self.assertIn("no se sabe qué prueba lo mató", no_fiable[2])
        self.assertEqual(filas["m1"]["no_fiable"], no_fiable[0].split(": ", 1)[1])
        self.assertEqual(base.leer_registro(self.registro), antes)
        fin = io.StringIO()
        with contextlib.redirect_stdout(fin):
            self.assertEqual(base.cerrar((malos, no_fiable), 4, 4, "nombrados"), 1)
        self.assertIn("NO FIABLE (3), los MUERTO no valen", fin.getvalue())

    def test_una_pasada_con_cada_muerte_confirmada_apunta_el_registro(self):
        confirmadas = []

        def confirmar(d, quien):
            confirmadas.append(quien["fichero"])
            return base.Veredicto("pasa", pasaron={"t"})

        M = {n: self.M[n] for n in ("m0", "m1", "m2")}
        (malos, no_fiable), _ = self.pasar(
            lambda d, n, f, a: matar(d) if n != "m1" else ([], []), list(M), M=M,
            confirmar=confirmar)
        self.assertEqual((malos, no_fiable), (["m1"], []))
        self.assertEqual(confirmadas, ["pruebas/unidad/x.test.ts"] * 2)  # solo los MUERTO
        self.assertEqual(sorted(base.leer_registro(self.registro)), ["m0", "m2"])

    def test_con_un_proceso_matado_una_confirmacion_que_no_pasa_se_repite(self):
        # La causa ya se sabe (el núcleo mató algo, quizá la propia confirmación): se repite, como
        # cualquier SIN RESULTADO, y la segunda vez dice lo de verdad; la pasada sigue siendo fiable.
        veces = []

        def correr(d, nombre, fichero, asesino_):
            veces.append(nombre)
            return matar(d)

        def confirmar(d, quien):
            if len(veces) == 1:
                base._medir("confirmar", 0.1, -9)
                return base.Veredicto("cae", "unidad (x)")
            return base.Veredicto("pasa", pasaron={"t"})

        (malos, no_fiable), _ = self.pasar(correr, ["m0"], confirmar=confirmar)
        self.assertEqual((veces, malos, no_fiable), (["m0", "m0"], [], []))
        self.assertEqual((self.filas()[0]["resultado"], self.filas()[0]["intentos"]), ("MUERTO", 2))
        self.assertEqual(list(base.leer_registro(self.registro)), ["m0"])

    def test_los_avisos_se_imprimen_en_el_hilo_principal(self):
        import threading
        hilos = []
        salida = io.StringIO()

        class Salida(io.StringIO):
            def write(self, t):
                hilos.append(threading.current_thread() is threading.main_thread())
                return salida.write(t)

        def correr(d, n, f, a):
            base.avisar("aviso: de la medida")
            return [], [], ["aviso: algo"]

        with contextlib.redirect_stdout(Salida()):
            base.ejecutar_mutantes(["m0"], self.M, self.registro, self.copia, correr, 2)
        self.assertIn("aviso: algo", salida.getvalue())
        self.assertIn("aviso: de la medida", salida.getvalue())
        self.assertTrue(all(hilos), "se imprimió desde un hilo de los mutantes")


class CopiaBorrada(unittest.TestCase):
    def test_guardar_lo_de_una_copia_que_ya_no_esta_no_tumba_la_pasada(self):
        # Por qué: una copia que algo de fuera borró a medias acaba en ERROR; al guardar sus
        # registros, un FileNotFoundError paraba la pasada entera.
        import mutar_demonio
        d = os.path.join(tempfile.mkdtemp(prefix="borrada-"), "no-esta")
        self.addCleanup(subprocess.run, ["rm", "-rf", os.path.dirname(d)], check=True)
        for guardar in (mutar_demonio.guardar_registros, base.guardar_informes):
            try:
                dice = guardar(d, "x")
            except OSError as e:
                self.fail(f"{guardar.__name__} lanza {e!r}")
            self.assertIn("ya no está", dice)


class Huella(unittest.TestCase):
    def test_cambia_con_el_arbol(self):
        d = tempfile.mkdtemp(prefix="huella-")
        self.addCleanup(subprocess.run, ["rm", "-rf", d], check=True)
        with open(os.path.join(d, "a.ts"), "w", encoding="utf-8") as fh:
            fh.write("1")
        h = base.huella_de(d, ["a.ts"])
        with open(os.path.join(d, "a.ts"), "w", encoding="utf-8") as fh:
            fh.write("2")
        self.assertNotEqual(base.huella_de(d, ["a.ts"]), h)


class Registro(unittest.TestCase):
    """El registro de asesinos es estado del corredor (la regla de las pruebas, 2026-11-20): fuera del
    repositorio, así que ni entra en la huella ni en lo que cambió para --desde, ni va en un commit."""

    def test_los_registros_estan_fuera_del_repositorio(self):
        import mutar_demonio
        for registro in (base.REGISTRO, mutar_demonio.REGISTRO):
            rel = os.path.relpath(registro, base.RAIZ)
            ignorado = subprocess.run(["git", "-C", base.RAIZ, "check-ignore", "-q", rel])
            self.assertEqual(ignorado.returncode, 0, f"{rel} no lo ignora git")
            self.assertNotIn(rel, base.ficheros())


# Estuvieron en cuarentena en la CI (2026-11-26, incidencia #74 de GitHub): con poca CPU dependían
# del reloj y fallaban a veces («primero SIGTERM…»; con la CPU limitada, «otro Ctrl-C mientras espera a los hilos…» fallaba siempre), porque se sincronizaban
# con esperas fijas («le da tiempo», sleep de 0,3 y 0,5 s, sondeos cada 10 ms con plazos de 1 a
# 10 s). Arreglado (2026-12-29): cada espera es a algo que pasa y se ve. El grupo que se apunta en
# _GRUPOS (que avisa); la orden que escribe en una FIFO cuando ya tiene su `trap`; el SIGTERM que
# manda el principal (se apuntan las señales de _senal); el principal que se pone a esperar a sus
# hilos (shutdown con wait) o que recoge un resultado (as_completed); el hijo que acaba sin que
# nadie lo recoja (waitid con WNOWAIT). Lo que no tiene que pasar se mira cuando todo ha acabado, y
# lo que se mataba «a tiempo» se mira en las señales que se mandaron. Los plazos que quedan (GUARDA)
# solo cortan un cuelgue: lo que se prueba tarda milisegundos.
class Parar(unittest.TestCase):
    """Un fallo o un Ctrl-C para la pasada en seguida: no empieza nada más, las suites en curso se
    matan (su grupo de procesos entero) y no se sale hasta que los hilos han parado."""

    # Segundos, solo para que una prueba rota caiga en vez de colgarse. Menos que el `sleep 30` de
    # las órdenes: una suite que nadie mata (y que acaba sola a los 30 s) hace caer la prueba.
    GUARDA = 20

    def setUp(self):
        import signal
        from concurrent.futures import ThreadPoolExecutor
        self.dir = tempfile.mkdtemp(prefix="parar-")
        self.addCleanup(subprocess.run, ["rm", "-rf", self.dir], check=True)
        self.registro = os.path.join(self.dir, "m.json")
        self.M = {f"m{i}": ("f.txt", "uno", "dos") for i in range(6)}
        antes = base.GRACIA
        base.GRACIA = 1
        self.addCleanup(setattr, base, "GRACIA", antes)
        self.addCleanup(base._PARANDO.clear)
        # Lo que ha pasado (ver apuntar), los grupos que se apuntan en _GRUPOS (en orden) y las
        # señales que se mandan a grupos: (desde el hilo principal, a qué grupos, cuál).
        self.cond = threading.Condition()
        self.hechos, self.grupos, self.senales = set(), [], []
        prueba = self

        class Apuntados(set):
            """_GRUPOS, que además avisa de cada grupo que se apunta («grupo»)."""

            def add(self, g):
                super().add(g)
                with prueba.cond:
                    prueba.grupos.append(g)
                    prueba.hechos.add("grupo")
                    prueba.cond.notify_all()

        senal_antes = base._senal

        def senal(grupos, s):
            grupos = frozenset(grupos)
            senal_antes(grupos, s)
            principal = threading.current_thread() is threading.main_thread()
            with prueba.cond:
                prueba.senales.append((principal, grupos, s))
                if principal and s == signal.SIGTERM:
                    prueba.hechos.add("sigterm")  # ya mandado: el principal está dando tiempo
                prueba.cond.notify_all()

        class Hilos(ThreadPoolExecutor):
            """Apunta «esperando» cuando alguien se pone a esperar a sus hilos."""

            def shutdown(self, wait=True, *, cancel_futures=False):
                if wait:
                    prueba.apuntar("esperando")
                super().shutdown(wait=wait, cancel_futures=cancel_futures)

        self.Hilos = Hilos
        grupos_antes = base._GRUPOS
        base._GRUPOS, base._senal = Apuntados(), senal
        self.addCleanup(setattr, base, "_senal", senal_antes)
        self.addCleanup(setattr, base, "_GRUPOS", grupos_antes)
        self.addCleanup(self.limpiar_grupos)  # (antes de devolver _GRUPOS: limpia el de la prueba)
        # Los Ctrl-C de estas pruebas (SIGINT al hilo principal) solo valen dentro de `ctrl_c`: uno
        # que llegue fuera (un mutante a mano que sale antes) se apunta y la prueba cae, en vez de
        # tumbar unittest entero con un KeyboardInterrupt suelto.
        self.armado, self.tarde = False, []

        def manejador(senal, marco):
            if self.armado:
                raise KeyboardInterrupt()
            self.tarde.append(senal)

        antes = signal.signal(signal.SIGINT, manejador)
        self.addCleanup(signal.signal, signal.SIGINT, antes)
        self.addCleanup(lambda: self.assertEqual(self.tarde, [], "un Ctrl-C llegó fuera de tiempo"))

    def limpiar_grupos(self):
        """Lo que una prueba (o un mutante a mano) dejara vivo, fuera."""
        import signal
        with base._CERROJO_GRUPOS:
            base._senal(set(base._GRUPOS), signal.SIGKILL)
            base._GRUPOS.clear()

    def apuntar(self, hecho):
        with self.cond:
            self.hechos.add(hecho)
            self.cond.notify_all()

    def esperar_hechos(self, *hechos, alguno=False):
        """Espera a que hayan pasado todos los `hechos` (con `alguno`, uno), como mucho GUARDA s.
        Devuelve si pasaron."""
        cumple = any if alguno else all
        with self.cond:
            return self.cond.wait_for(lambda: cumple(h in self.hechos for h in hechos), self.GUARDA)

    def del_principal(self, senal):
        """Los grupos a los que el hilo principal mandó `senal`."""
        with self.cond:
            return set().union(*(g for principal, g, s in self.senales if principal and s == senal))

    def listo(self):
        """Una FIFO que la orden escribe (`echo listo > "$L"`) cuando está lista (con su `trap`
        puesto); en cuanto lo hace se apunta «listo». Un hilo espera en select a que haya algo que
        leer: sin mirar el reloj."""
        import select
        marca = tempfile.mkdtemp(prefix="listo-")  # fuera de self.dir, que tiene que quedar vacío
        self.addCleanup(subprocess.run, ["rm", "-rf", marca], check=True)
        ruta = os.path.join(marca, "listo")
        os.mkfifo(ruta)
        # Con la lectura abierta desde ya, la orden no se queda esperando al abrirla para escribir;
        # y en Linux select no la da por legible hasta que alguien la ha abierto para escribir.
        fd = os.open(ruta, os.O_RDONLY | os.O_NONBLOCK)
        despertar, para_despertar = os.pipe()  # para que el hilo acabe si la orden nunca escribe

        def leer():
            legibles, _, _ = select.select([fd, despertar], [], [])
            if fd in legibles:
                self.apuntar("listo")

        hilo = threading.Thread(target=leer)
        hilo.start()

        def cerrar():
            os.write(para_despertar, b".")
            hilo.join()
            for f in (fd, despertar, para_despertar):
                os.close(f)

        self.addCleanup(cerrar)
        return ruta

    @contextlib.contextmanager
    def ctrl_c(self, *hechos):
        """Mientras dura: SIGINT al hilo principal (un Ctrl-C), una vez, en cuanto han pasado todos
        los `hechos`. Al salir se desarma antes que nada: lo que llegue después se apunta como
        tarde.
        Cada prueba elige hechos tras los que el principal no puede salir de donde se le quiere
        interrumpir hasta que el Ctrl-C se atiende (espera a una suite que vive 30 s)."""
        import signal
        principal = threading.main_thread().ident
        fin = []

        def hilo():
            with self.cond:
                self.cond.wait_for(lambda: fin or all(h in self.hechos for h in hechos),
                                   self.GUARDA)
                if self.armado and all(h in self.hechos for h in hechos):
                    signal.pthread_kill(principal, signal.SIGINT)

        t = threading.Thread(target=hilo)
        self.armado = True
        t.start()
        try:
            yield
        finally:
            with self.cond:
                self.armado = False
                fin.append(True)
                self.cond.notify_all()
            t.join()

    def copia(self):
        d = tempfile.mkdtemp(prefix="copia-", dir=self.dir)
        with open(os.path.join(d, "f.txt"), "w", encoding="utf-8") as fh:
            fh.write("uno\n")
        return d

    def test_un_fallo_no_deja_empezar_a_los_demas(self):
        # Un hilo. m0 sale VIVO y, mientras el principal imprime su línea (retenido ahí hasta que
        # el hilo ha pasado por todas las demás tareas), el hilo, libre, coge m1, que falla, y luego
        # las demás: el principal aún no sabe nada. Solo las para que m1 pusiera _PARANDO antes de
        # acabar, y que cada tarea lo mire al empezar. m1 no falla hasta que el principal tiene lo
        # de m0: así lo de m0 sale primero de as_completed.
        import concurrent.futures
        llamadas, futuros = [], []
        imprimiendo = threading.Event()
        de_verdad = base.as_completed
        guarda = self.GUARDA

        def as_completed(fs):
            futuros.extend(fs)  # en el orden en que se pidieron: m0…m5
            return de_verdad(fs)

        def correr(d, nombre, fichero, asesinos):
            llamadas.append(nombre)
            if nombre == "m1":
                imprimiendo.wait(guarda)
                raise RuntimeError("roto")
            return [], []

        class Salida(io.StringIO):
            def write(self, t):
                if t.startswith("VIVO") and " m0 (" in t:
                    imprimiendo.set()
                    _, pendientes = concurrent.futures.wait(futuros[1:], guarda)
                    if pendientes:
                        raise AssertionError("el hilo no pasó por todas las tareas")
                return super().write(t)

        with (mock.patch.object(base, "as_completed", as_completed),
              contextlib.redirect_stdout(Salida()), self.assertRaisesRegex(RuntimeError, "roto")):
            base.ejecutar_mutantes(list(self.M), self.M, self.registro, self.copia, correr, 1)
        self.assertEqual(llamadas, ["m0", "m1"])
        self.assertEqual(os.listdir(self.dir), [], "quedan copias")
        self.assertFalse(base._PARANDO.is_set())

    def test_otro_ctrl_c_mientras_dice_que_para_no_deja_la_cola_andando(self):
        # El primer Ctrl-C llega al principal mientras imprime lo de m0; el segundo, mientras dice
        # «parando». Antes de imprimir nada, la cola ya está parada: de m2 en adelante no empieza
        # ninguno. m1 (el único hilo lo coge al acabar m0) sigue corriendo hasta que se para la
        # pasada (si no se para, lo apunta y la prueba cae). Se mira al salir, con los hilos
        # parados.
        llamadas = []

        def correr(d, nombre, fichero, asesinos):
            llamadas.append(nombre)
            if nombre == "m1" and not base._PARANDO.wait(self.GUARDA):
                llamadas.append("m1: la pasada no se paró")
            return [], []

        class Salida(io.StringIO):
            def write(self, t):
                if (t.startswith("VIVO") and " m0 (" in t) or t.startswith("parando"):
                    raise KeyboardInterrupt()
                return super().write(t)

        with contextlib.redirect_stdout(Salida()), self.assertRaises(KeyboardInterrupt):
            base.ejecutar_mutantes(list(self.M), self.M, self.registro, self.copia, correr, 1)
        self.assertLessEqual(set(llamadas), {"m0", "m1"}, llamadas)

    def test_el_fallo_de_verdad_y_no_el_parado_de_otro(self):
        # m1 ve la pasada parada (su suite siguiente no empieza) antes de que llegue el fallo de m0:
        # lo que sale tiene que ser el fallo, no el Parado. m0 no falla hasta que el principal ha
        # recogido lo de m1 y pide el resultado siguiente.
        de_verdad = base.as_completed

        def as_completed(fs):
            for f in de_verdad(fs):
                yield f
                self.apuntar("recogido")

        def correr(d, nombre, fichero, asesinos):
            if nombre == "m1":
                raise base.Parado()
            self.esperar_hechos("recogido")
            raise RuntimeError("roto")

        with (mock.patch.object(base, "as_completed", as_completed),
              self.assertRaisesRegex(RuntimeError, "roto")):
            base.ejecutar_mutantes(["m0", "m1"], self.M, self.registro, self.copia, correr, 2)

    def parar_con(self, preparar, despues='echo listo > "$L"; exec sleep 30', otro_ctrl_c=False):
        """Un mutante (m0) corre `sh -c "PREPARAR DESPUES"`, con L la FIFO de `listo` (con
        base.ejecutar); DESPUES escribe en ella cuando está lista. Otro (m1) lanza KeyboardInterrupt
        (como un Ctrl-C) en cuanto el grupo del primero está apuntado y la orden lista (si no, la
        señal llegaría antes que su `trap`). Con `otro_ctrl_c`, un SIGINT de verdad al principal en cuanto ha mandado SIGTERM a
        las suites (mientras les da tiempo). El hilo de m0, al acabar su suite, sigue ocupado hasta
        que el principal se pone a esperarlo (o ha salido sin esperarlo). Devuelve (segundos hasta
        salir, el grupo, si el hilo de m0 había terminado al salir)."""
        terminado = []
        self.ruta_listo = listo = self.listo()
        orden = ["sh", "-c", f'L="{listo}"; {preparar} {despues}']
        armar = self.ctrl_c("sigterm") if otro_ctrl_c else contextlib.nullcontext()

        def correr(d, nombre, fichero, asesinos):
            if nombre == "m0":
                try:
                    base.ejecutar(orden, d, None, 60)
                finally:
                    if self.esperar_hechos("esperando", "salio", alguno=True):
                        terminado.append(True)
                return [], []
            if not self.esperar_hechos("grupo", "listo"):
                raise AssertionError("la suite de m0 no empezó")
            raise KeyboardInterrupt()

        inicio = time.monotonic()
        with (mock.patch.object(base, "ThreadPoolExecutor", self.Hilos),
              self.assertRaises(KeyboardInterrupt), armar):
            base.ejecutar_mutantes(["m0", "m1", "m2", "m3"], self.M, self.registro, self.copia,
                                   correr, 2)
        segundos, al_salir = time.monotonic() - inicio, list(terminado)
        self.apuntar("salio")  # (si salió sin esperarlo, el hilo de m0 acaba ahora)
        return segundos, self.grupos[0], al_salir

    def test_vivo_no_cuenta_los_zombis(self):
        # Un hijo en su propio grupo que acaba y nadie recoge: un zombi. killpg(…, 0) aún lo ve; el
        # grupo ya no tiene a nadie vivo. waitid con WNOWAIT espera a que acabe sin recogerlo.
        p = subprocess.Popen(["true"], start_new_session=True)
        try:
            os.waitid(os.P_PID, p.pid, os.WEXITED | os.WNOWAIT)
            with open(f"/proc/{p.pid}/stat", encoding="utf-8") as fh:
                self.assertEqual(fh.read().rsplit(")", 1)[1].split()[0], "Z")
            os.killpg(p.pid, 0)  # sigue ahí para killpg
            self.assertFalse(base._vivo(p.pid))
        finally:
            p.wait()
        self.assertFalse(base._vivo(p.pid))

    def test_vivo_cuenta_un_proceso_vivo(self):
        p = subprocess.Popen(["sleep", "30"], start_new_session=True)
        try:
            self.assertTrue(base._vivo(p.pid))
        finally:
            p.kill()
            p.wait()

    def test_un_ctrl_c_mata_las_suites_en_curso_y_espera_a_los_hilos(self):
        import signal
        segundos, grupo, terminado = self.parar_con("")
        self.assertIn(grupo, self.del_principal(signal.SIGTERM), "no se mandó parar a la suite")
        self.assertLess(segundos, self.GUARDA)
        self.assertFalse(base._vivo(grupo), "la suite sigue viva")
        self.assertEqual(terminado, [True], "salió antes de que parara el hilo")
        self.assertEqual(os.listdir(self.dir), [], "quedan copias")
        self.assertFalse(base._PARANDO.is_set())

    def test_lo_que_no_para_con_sigterm_recibe_sigkill(self):
        import signal
        segundos, grupo, _ = self.parar_con("trap '' TERM;")  # GRACIA es 1 aquí
        self.assertIn(grupo, self.del_principal(signal.SIGKILL), "no recibió SIGKILL")
        self.assertLess(segundos, self.GUARDA)
        self.assertFalse(base._vivo(grupo), "la suite sigue viva")

    def test_primero_sigterm_para_que_la_suite_limpie(self):
        # scripts/entorno.sh quita su demonio al recibir SIGTERM; con SIGKILL directo no podría.
        # GRACIA larga: la suite tiene todo el tiempo para limpiar (y sale en cuanto lo hace).
        # Avisa de que está lista el proceso en segundo plano, después de volver a SIGTERM por
        # defecto: con `sleep 30 & wait` y el aviso antes, un SIGTERM que llegaba entre su fork y su
        # exec se perdía (6 de 300 veces en una CPU) y vivía sus 30 s.
        base.GRACIA = 60
        segundos, grupo, _ = self.parar_con(
            """trap 'touch "$L.limpio"; exit 0' TERM;""",
            '(trap - TERM; echo listo > "$L"; exec sleep 30) & wait')
        self.assertLess(segundos, self.GUARDA)
        self.assertFalse(base._vivo(grupo), "la suite sigue viva")
        self.assertTrue(os.path.exists(self.ruta_listo + ".limpio"), "no recibió SIGTERM")

    def test_otro_ctrl_c_mientras_da_tiempo_mata_ya(self):
        # GRACIA larga y una suite que no para con SIGTERM: solo el SIGKILL de «ya» la mata (sin él,
        # vive sus 30 s y no recibe SIGKILL del principal).
        import signal
        base.GRACIA = 60
        segundos, grupo, _ = self.parar_con("trap '' TERM;", otro_ctrl_c=True)
        self.assertIn(grupo, self.del_principal(signal.SIGKILL), "no recibió SIGKILL")
        self.assertLess(segundos, self.GUARDA)
        self.assertFalse(base._vivo(grupo), "la suite sigue viva")

    def test_otro_ctrl_c_mientras_espera_a_los_hilos_para_la_cola_y_mata_ya(self):
        # Un hilo corre una suite que no para con SIGTERM; otra tarea espera en la cola. Un Ctrl-C
        # en cuanto el principal se pone a esperar a los hilos (con la suite apuntada y lista): la
        # cola no sigue y la suite muere ya (SIGKILL sin esperar GRACIA, que aquí es larga).
        import signal
        base.GRACIA = 60
        listo = self.listo()
        empezo = threading.Event()
        hilos = self.Hilos(max_workers=1)
        hilos.submit(base.ejecutar,
                     ["sh", "-c", f"trap '' TERM; echo listo > \"{listo}\"; exec sleep 30"],
                     self.dir, None, 60)
        hilos.submit(empezo.set)
        inicio = time.monotonic()
        with self.ctrl_c("grupo", "listo", "esperando"):
            interrumpido = base.esperar_hilos(hilos)
        segundos = time.monotonic() - inicio
        self.assertTrue(interrumpido)
        grupo = self.grupos[0]
        self.assertIn(grupo, self.del_principal(signal.SIGKILL), "no recibió SIGKILL")
        self.assertLess(segundos, self.GUARDA)
        self.assertFalse(base._vivo(grupo), "la suite sigue viva")
        self.assertFalse(empezo.is_set(), "la cola siguió")

    def test_un_ctrl_c_de_verdad_mientras_espera_resultados(self):
        # Otro proceso, con la pasada de verdad (ejecutar_mutantes, base.ejecutar, as_completed):
        # se le manda SIGINT como lo manda la terminal, mientras el principal espera resultados.
        # Avisa («grupos …») cuando sus dos suites están apuntadas y el principal ya está en
        # as_completed: hasta que alguien las mate, viven 30 s.
        import signal
        guion = f"""
import os, sys, tempfile, threading
sys.path.insert(0, {os.path.dirname(os.path.abspath(__file__))!r})
import mutar_mae_org as base
base.GRACIA = 1
dir_ = {self.dir!r}
M = {{f"m{{i}}": ("f.txt", "uno", "dos") for i in range(4)}}
cond, esperando = threading.Condition(), []
class Apuntados(set):
    def add(self, g):
        super().add(g)
        with cond:
            cond.notify_all()
base._GRUPOS = Apuntados()
de_verdad = base.as_completed
def as_completed(fs):
    with cond:
        esperando.append(True)
        cond.notify_all()
    yield from de_verdad(fs)
base.as_completed = as_completed
def copia():
    d = tempfile.mkdtemp(dir=dir_)
    open(os.path.join(d, "f.txt"), "w").write("uno\\n")
    return d
def correr(d, nombre, f, a):
    base.ejecutar(["sleep", "30"], d, None, 60)
    return [], []
def avisar():
    with cond:
        cond.wait_for(lambda: esperando and len(base._GRUPOS) >= 2)
    with base._CERROJO_GRUPOS:
        grupos = list(base._GRUPOS)
    print("grupos", *grupos, flush=True)
threading.Thread(target=avisar, daemon=True).start()
base.ejecutar_mutantes(list(M), M, os.path.join(dir_, "m.json"), copia, correr, 2)
"""
        hijo = subprocess.Popen([sys.executable, "-c", guion], stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True)
        try:
            linea = []
            for texto in hijo.stdout:  # (antes, quizá algún aviso)
                linea = texto.split()
                if linea[:1] == ["grupos"]:
                    break
            if linea[:1] != ["grupos"]:  # (stderr solo entonces: leerlo espera a que acabe)
                self.fail(hijo.stderr.read())
            grupos = [int(g) for g in linea[1:]]
            self.addCleanup(base._senal, set(grupos), signal.SIGKILL)
            inicio = time.monotonic()
            hijo.send_signal(signal.SIGINT)
            _, err = hijo.communicate(timeout=self.GUARDA)
        finally:
            if hijo.poll() is None:
                hijo.kill()
                hijo.wait()
        self.assertLess(time.monotonic() - inicio, self.GUARDA)
        self.assertNotEqual(hijo.returncode, 0)
        self.assertIn("KeyboardInterrupt", err)
        self.assertEqual(len(grupos), 2)
        for g in grupos:
            self.assertFalse(base._vivo(g), f"la suite {g} sigue viva")
        self.assertEqual(os.listdir(self.dir), [], "quedan copias")

    def test_un_ctrl_c_mientras_da_tiempo_a_su_suite_acaba_en_sigkill(self):
        # En el hilo principal (la copia sin mutar): el Ctrl-C llega (con el grupo apuntado y la
        # orden lista) y, mientras ejecutar da tiempo a su grupo, otro (aquí, matar_grupos lanza en
        # seguida). El grupo muere igual.
        import signal
        listo = self.listo()
        antes = base.matar_grupos

        def matar(*a, **k):
            raise KeyboardInterrupt()

        base.matar_grupos = matar
        inicio = time.monotonic()
        try:
            with self.assertRaises(KeyboardInterrupt), self.ctrl_c("grupo", "listo"):
                orden = f"trap '' TERM; echo listo > \"{listo}\"; exec sleep 30"
                base.ejecutar(["sh", "-c", orden], self.dir, None, 60)
        finally:
            base.matar_grupos = antes
        segundos = time.monotonic() - inicio
        self.assertEqual(len(self.grupos), 1)
        self.assertIn(self.grupos[0], self.del_principal(signal.SIGKILL), "no recibió SIGKILL")
        self.assertLess(segundos, self.GUARDA)
        self.assertFalse(base._vivo(self.grupos[0]), "la suite sigue viva")
        self.assertEqual(base._GRUPOS, set(), "el grupo sigue apuntado")

    def test_un_ctrl_c_justo_tras_lanzar_mata_el_grupo(self):
        # El Ctrl-C llega con el grupo ya lanzado y apuntado, antes de esperarlo.
        apuntados = []

        class Interrumpe(set):
            def add(self, g):
                super().add(g)
                apuntados.append(g)
                raise KeyboardInterrupt()

        antes = base._GRUPOS
        base._GRUPOS = Interrumpe()
        inicio = time.monotonic()
        try:
            with self.assertRaises(KeyboardInterrupt):
                base.ejecutar(["sleep", "30"], self.dir, None, 60)
            quedan = set(base._GRUPOS)
        finally:
            base._GRUPOS = antes
        self.addCleanup(base._senal, set(apuntados), __import__("signal").SIGKILL)
        self.assertLess(time.monotonic() - inicio, self.GUARDA)
        self.assertFalse(base._vivo(apuntados[0]), "la suite sigue viva")
        self.assertEqual(quedan, set())

    def test_el_grupo_sigue_apuntado_mientras_le_quede_un_proceso(self):
        # La suite acaba, pero deja algo en segundo plano en su grupo: parar tiene que alcanzarlo.
        import signal
        self.assertTrue(base.ejecutar(["sh", "-c", "sleep 30 & exit 0"], self.dir, None, 60))
        with base._CERROJO_GRUPOS:
            grupos = set(base._GRUPOS)
        self.addCleanup(base._senal, grupos, signal.SIGKILL)
        self.assertEqual(len(grupos), 1)
        grupo = next(iter(grupos))
        self.assertTrue(base._vivo(grupo))
        base.matar_grupos(gracia=1)
        self.assertFalse(base._vivo(grupo), "parar no lo alcanzó")
        with base._CERROJO_GRUPOS:
            base._podar()
            self.assertEqual(base._GRUPOS, set())

    def test_parando_no_empieza_ninguna_suite(self):
        base._PARANDO.set()
        testigo = os.path.join(self.dir, "empezo")
        with self.assertRaises(base.Parado):
            base.ejecutar(["touch", testigo], self.dir, None, 10)
        self.assertFalse(os.path.exists(testigo))
        self.assertEqual(base._GRUPOS, set())

    def test_un_ctrl_c_en_el_hilo_principal_mata_su_suite(self):
        # La copia sin mutar corre en el hilo principal: el Ctrl-C de la terminal no llega a su grupo
        # (va en su sesión), así que lo mata ejecutar. El Ctrl-C, con el grupo ya apuntado.
        inicio = time.monotonic()
        with self.assertRaises(KeyboardInterrupt), self.ctrl_c("grupo"):
            base.ejecutar(["sleep", "30"], self.dir, None, 60)
        self.assertLess(time.monotonic() - inicio, self.GUARDA)
        self.assertFalse(base._vivo(self.grupos[0]), "la suite sigue viva")
        self.assertEqual(base._GRUPOS, set())


class CopiaAMedias(unittest.TestCase):
    """Una copia que falla a medias no deja su directorio en TMPDIR."""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="tmp-")
        self.addCleanup(subprocess.run, ["rm", "-rf", self.tmp], check=True)
        antes = (base.FOTO, os.environ.get("TMPDIR"), base.shutil.copytree)
        base.FOTO = tempfile.mkdtemp(prefix="foto-", dir=self.tmp)
        os.environ["TMPDIR"] = self.tmp

        def restaurar():
            base.FOTO = antes[0]
            if antes[1] is None:
                os.environ.pop("TMPDIR", None)
            else:
                os.environ["TMPDIR"] = antes[1]
            base.shutil.copytree = antes[2]
        self.addCleanup(restaurar)

    def copias(self):
        return [n for n in os.listdir(self.tmp) if n.startswith("mutante-")]

    def test_mae_org(self):
        def copytree(origen, destino, **k):
            open(os.path.join(destino, "a medias"), "w").close()
            raise OSError("disco lleno")

        base.shutil.copytree = copytree
        with self.assertRaises(OSError):
            base.copia()
        self.assertEqual(self.copias(), [])

    def test_demonio(self):
        import mutar_demonio
        antes = (mutar_demonio.enlazar_entorno, base.RAIZ)
        base.RAIZ = self.tmp  # el node_modules de la copia apunta aquí (no se sigue)

        def enlazar(d):
            raise OSError("sin permiso")

        mutar_demonio.enlazar_entorno = enlazar
        try:
            with self.assertRaises(OSError):
                mutar_demonio.copia()
        finally:
            mutar_demonio.enlazar_entorno, base.RAIZ = antes
        self.assertEqual(self.copias(), [])


class Cierre(unittest.TestCase):
    """La última línea y el código de salida, en los dos corredores (main)."""

    def probar(self, modulo):
        import contextlib
        import io
        antes = {k: getattr(modulo, k) for k in ("M", "mutar", "REGISTRO")}
        antes_base = (base.instantanea, base.quitar_instantanea)
        dir_ = tempfile.mkdtemp(prefix="cierre-")
        self.addCleanup(subprocess.run, ["rm", "-rf", dir_], check=True)
        modulo.M = {"a": ("f", "x", "y")}
        modulo.REGISTRO = os.path.join(dir_, "m.json")
        base.instantanea = lambda: dir_
        base.quitar_instantanea = lambda: None
        if modulo is not base:
            antes["enlazar_entorno"] = modulo.enlazar_entorno
            modulo.enlazar_entorno = lambda d: None
        try:
            for r, codigo, empieza in (
                    (([], ["MAL    canario 2 de 2 (sin mutar): caen unidad"]), 1, "NO FIABLE"),
                    (([], []), 0, "no muertos: []"),
                    ((["a"], []), 1, "no muertos: ['a']")):
                modulo.mutar = lambda e, t, c, r=r: r
                salida = io.StringIO()
                with contextlib.redirect_stdout(salida):
                    self.assertEqual(modulo.main(["a", "--trabajos", "2"]), codigo, r)
                ultima = salida.getvalue().splitlines()[-1]
                self.assertTrue(ultima.startswith(empieza), ultima)
        finally:
            for k, v in antes.items():
                setattr(modulo, k, v)
            base.instantanea, base.quitar_instantanea = antes_base

    def test_mae_org(self):
        self.probar(base)

    def test_demonio(self):
        import mutar_demonio
        self.probar(mutar_demonio)


class Hilos(unittest.TestCase):
    def test_los_mutantes_a_la_vez_nunca_pasan_de_los_nucleos(self):
        sin_slurm(self)
        # Por qué: cada suite, sin tope, toma casi todos los núcleos; con `trabajos` a la vez, sus
        # hilos juntos no pueden pasar de los núcleos (salvo con uno solo por mutante).
        antes = (getattr(os, "process_cpu_count", None), os.cpu_count)
        try:
            for nucleos in range(1, 33):
                os.process_cpu_count = os.cpu_count = (lambda n=nucleos: n)
                for trabajos in range(1, nucleos + 1):
                    h = base.hilos_por_mutante(trabajos)
                    self.assertGreaterEqual(h, 1)
                    self.assertLessEqual(h * trabajos, nucleos, (nucleos, trabajos))
                    self.assertGreater((h + 1) * trabajos, nucleos, (nucleos, trabajos))
            os.process_cpu_count = os.cpu_count = (lambda: 16)
            self.assertEqual(base.hilos_por_mutante(8), 2)
        finally:
            if antes[0] is not None:
                os.process_cpu_count = antes[0]
            os.cpu_count = antes[1]

    def test_la_copia_sin_mutar_con_los_mismos_hilos_que_los_mutantes(self):
        import mutar_demonio
        # 16 núcleos y 4 a la vez: 4 hilos cada uno (con 1, cualquier tope fijo a 1 pasaría).
        self.addCleanup(setattr, base, "nucleos", base.nucleos)
        base.nucleos = lambda: 16
        for modulo, resultado in ((base, ([], [])), (mutar_demonio, ([], [], []))):
            dir_ = tempfile.mkdtemp(prefix="hilos-")
            self.addCleanup(subprocess.run, ["rm", "-rf", dir_], check=True)

            def copia():
                d = tempfile.mkdtemp(prefix="copia-", dir=dir_)
                with open(os.path.join(d, "f.txt"), "w", encoding="utf-8") as fh:
                    fh.write("uno\n")
                return d

            vistos = []

            def correr(d, *a, hilos, **k):
                vistos.append(("mutante", hilos))
                base.asegurar_base("unidad")
                return resultado

            def correr_suite(d, s, *, hilos, **k):
                vistos.append((k.get("fase"), hilos))
                return base.Veredicto("pasa", pasaron={"t"})

            antes = {k: getattr(modulo, k)
                     for k in ("M", "REGISTRO", "RESULTADOS", "copia", "correr", "correr_suite")}
            modulo.M = {"m": ("f.txt", "uno", "dos")}
            modulo.REGISTRO = os.path.join(dir_, "m.json")
            modulo.RESULTADOS = os.path.join(dir_, "r.jsonl")
            modulo.copia, modulo.correr, modulo.correr_suite = copia, correr, correr_suite
            if modulo is mutar_demonio:  # sin Docker
                antes["quitar_demonios"] = modulo.quitar_demonios
                modulo.quitar_demonios = lambda d, interrumpido=False: []
            try:
                with contextlib.redirect_stdout(io.StringIO()):
                    modulo.mutar(["m"], 4)
            finally:
                for k, v in antes.items():
                    setattr(modulo, k, v)
            # El mutante y su línea base: los mismos.
            self.assertEqual(vistos, [("mutante", 4), ("base:unidad", 4)], modulo.__name__)


class Memoria(unittest.TestCase):
    """Un proceso matado por falta de memoria puede hacer caer una prueba: el mutante que lo vio no
    tiene resultado y se repite una vez. Con un cgroup de mentira (PROC_CGROUP y CGROUP_FS)."""

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="memoria-")
        self.addCleanup(subprocess.run, ["rm", "-rf", self.dir], check=True)
        self.registro = os.path.join(self.dir, "m.json")
        cg = os.path.join(self.dir, "fs", "prueba.scope")
        os.makedirs(cg)
        self.eventos = os.path.join(cg, "memory.events")
        self.n = 0
        self.oom(0)
        with open(os.path.join(cg, "memory.peak"), "w", encoding="utf-8") as fh:
            fh.write(f"{3 * 2**20}\n")
        proc = os.path.join(self.dir, "cgroup")
        with open(proc, "w", encoding="utf-8") as fh:
            fh.write("0::/prueba.scope\n")
        antes = (base.PROC_CGROUP, base.CGROUP_FS)
        base.PROC_CGROUP, base.CGROUP_FS = proc, os.path.join(self.dir, "fs")

        def restaurar():
            base.PROC_CGROUP, base.CGROUP_FS = antes
        self.addCleanup(restaurar)
        self.M = {f"m{i}": ("f.txt", "uno", "dos") for i in range(4)}

    def oom(self, n):
        self.n += n
        with open(self.eventos, "w", encoding="utf-8") as fh:
            fh.write(f"low 0\nhigh 0\nmax 3\noom 1\noom_kill {self.n}\noom_group_kill 0\n")

    def copia(self):
        d = tempfile.mkdtemp(prefix="copia-", dir=self.dir)
        with open(os.path.join(d, "f.txt"), "w", encoding="utf-8") as fh:
            fh.write("uno\n")
        return d

    def pasar(self, oom_en, vivos=(), veces=1):
        cuenta = {}

        def correr(d, nombre, fichero, asesino_):
            cuenta[nombre] = cuenta.get(nombre, 0) + 1
            if nombre == oom_en and cuenta[nombre] <= veces:
                self.oom(1)
            return ([], []) if nombre in vivos else matar(d)

        salida = io.StringIO()
        with contextlib.redirect_stdout(salida):
            r = base.ejecutar_mutantes(list(self.M), self.M, self.registro, self.copia, correr, 1)
        return r, salida.getvalue(), cuenta

    def test_sin_falta_de_memoria_dice_el_pico(self):
        (malos, no_fiable), salida, cuenta = self.pasar(None)
        self.assertEqual((malos, no_fiable), ([], []))
        self.assertEqual(sorted(base.leer_registro(self.registro)), sorted(self.M))
        self.assertIn("memoria: pico de 3 MiB", salida)
        self.assertEqual(set(cuenta.values()), {1})

    def test_un_oom_kill_durante_un_mutante_lo_repite_una_vez(self):
        (malos, _), salida, cuenta = self.pasar("m2")
        self.assertEqual(cuenta["m2"], 2)
        self.assertEqual(malos, [])  # la segunda vez, sin falta de memoria: MUERTO de verdad
        self.assertIn("aviso: m2: sin resultado (1 procesos matados por falta de memoria", salida)
        self.assertIn("memoria: 1 procesos matados", salida)

    def test_dos_veces_es_sin_resultado_y_no_cuenta_como_cazado(self):
        (malos, _), salida, cuenta = self.pasar("m2", veces=2)
        self.assertEqual(cuenta["m2"], 2)
        self.assertEqual(malos, ["m2"])
        self.assertIn("SIN RESULTADO m2", salida)
        self.assertNotIn("m2", base.leer_registro(self.registro))

    def test_un_vivo_con_oom_kill_sigue_vivo(self):
        (malos, _), salida, cuenta = self.pasar("m1", vivos={"m1"})
        self.assertEqual((malos, cuenta["m1"]), (["m1"], 1))
        self.assertIn("VIVO          m1", salida)

    def test_un_ctrl_c_mientras_dice_la_memoria_no_deja_muertos(self):
        # La pasada acabó y se para al decir el pico: aún no se había escrito el registro.
        class Salida(io.StringIO):
            def write(self, t):
                if t.startswith("memoria: pico"):
                    raise KeyboardInterrupt()
                return super().write(t)

        with contextlib.redirect_stdout(Salida()), self.assertRaises(KeyboardInterrupt):
            base.ejecutar_mutantes(list(self.M), self.M, self.registro, self.copia,
                                   lambda d, *a: matar(d), 1)
        self.assertEqual(base.leer_registro(self.registro), {})

    def test_sin_memory_events_se_avisa(self):
        os.remove(self.eventos)
        (_, no_fiable), salida, _ = self.pasar(None)
        self.assertIn("no se puede comprobar si faltó memoria", salida)
        self.assertEqual(no_fiable, [])

    def test_el_cgroup_de_verdad_se_lee(self):
        # En esta máquina (cgroup v2), lo de verdad: un número, no None.
        antes = (base.PROC_CGROUP, base.CGROUP_FS)
        base.PROC_CGROUP, base.CGROUP_FS = "/proc/self/cgroup", "/sys/fs/cgroup"
        try:
            cg = base.cgroup_propio()
            if cg is None or not os.path.exists(os.path.join(cg, "memory.events")):
                self.skipTest("sin cgroup v2 con memory.events")
            self.assertIsInstance(base.oom_kills(cg), int)
        finally:
            base.PROC_CGROUP, base.CGROUP_FS = antes


class CopiaSinMutar(unittest.TestCase):
    """La copia sin mutar de la línea base se borra aunque su suite se interrumpa."""

    def test_se_borra(self):
        dir_ = tempfile.mkdtemp(prefix="sin-mutar-")
        self.addCleanup(subprocess.run, ["rm", "-rf", dir_], check=True)

        def correr_suite(d, s):
            raise KeyboardInterrupt()

        bases = base.Bases(lambda: tempfile.mkdtemp(prefix="copia-", dir=dir_), correr_suite)
        with self.assertRaises(KeyboardInterrupt):
            bases.asegurar("unidad")
        self.assertEqual(os.listdir(dir_), [], "queda la copia sin mutar")


class Docker(unittest.TestCase):
    """quitar_demonios con un docker de mentira: con plazo, y lo que no se sabe se avisa."""

    def setUp(self):
        import mutar_demonio
        self.demonio = mutar_demonio
        self.d = "/copia/de/prueba"
        self.prefijo = ("mae-web-" + hashlib.sha256(self.d.encode()).hexdigest()[:8]
                        + "-pruebas-")
        self.llamadas = []
        antes = mutar_demonio.subprocess.run
        self.addCleanup(setattr, mutar_demonio.subprocess, "run", antes)

    class R:
        def __init__(self, returncode=0, stdout="", stderr=""):
            self.returncode, self.stdout, self.stderr = returncode, stdout, stderr

    def docker(self, responder):
        def run(args, **k):
            self.llamadas.append((args, k))
            return responder(args)
        self.demonio.subprocess.run = run

    def test_con_plazo_y_en_su_sesion(self):
        self.docker(lambda a: self.R(stdout=self.prefijo + "x\n") if a[1] == "ps" else self.R())
        self.assertEqual(self.demonio.quitar_demonios(self.d), [])
        self.assertTrue(any(a[1] == "rm" for a, _ in self.llamadas))
        for args, k in self.llamadas:
            self.assertEqual(k.get("timeout"), 60, args)
            self.assertTrue(k.get("start_new_session"), args)

    def test_un_docker_que_no_acaba_se_avisa(self):
        def responder(a):
            raise subprocess.TimeoutExpired(a, 60)
        self.docker(responder)
        avisos = self.demonio.quitar_demonios(self.d)
        self.assertEqual(len(avisos), 3)
        self.assertIn("no acabó", avisos[0])

    def test_un_listado_que_sale_mal_se_avisa(self):
        self.docker(lambda a: self.R(returncode=1, stderr="sin servicio"))
        avisos = self.demonio.quitar_demonios(self.d)
        self.assertEqual(len(avisos), 3)
        self.assertIn("no se sabe si quedan", avisos[0])

    def test_un_borrado_que_sale_mal_se_avisa(self):
        self.docker(lambda a: self.R(stdout=self.prefijo + "x\n") if a[1] == "ps"
                    else self.R(returncode=1, stderr="no") if a[1] == "rm" else self.R())
        avisos = self.demonio.quitar_demonios(self.d)
        self.assertEqual(len(avisos), 1)
        self.assertIn(self.prefijo + "x", avisos[0])

    def test_nada_listado_por_una_orden_que_acabo_bien_vale_tambien_tras_parar(self):
        # Corre en su sesión: un Ctrl-C de la terminal no la corta, y salió con 0.
        self.docker(lambda a: self.R())
        self.assertEqual(self.demonio.quitar_demonios(self.d), [])
        self.assertEqual(self.demonio.quitar_demonios(self.d, interrumpido=True), [])

    def test_tras_parar_un_docker_colgado_no_se_espera_tres_veces(self):
        def responder(a):
            raise subprocess.TimeoutExpired(a, 60)
        self.docker(responder)
        avisos = self.demonio.quitar_demonios(self.d, interrumpido=True)
        self.assertEqual(len(self.llamadas), 1)
        self.assertTrue(any("no contesta" in a for a in avisos), avisos)

    def test_tras_parar_un_borrado_colgado_corta_tambien(self):
        def responder(a):
            if a[1] == "ps":
                return self.R(stdout=self.prefijo + "x\n")
            raise subprocess.TimeoutExpired(a, 60)
        self.docker(responder)
        self.demonio.quitar_demonios(self.d, interrumpido=True)
        self.assertEqual([a[1] for a, _ in self.llamadas], ["ps", "rm"])

    def test_tras_parar_un_docker_que_sale_mal_no_corta_lo_demas(self):
        # Solo el plazo vencido corta: una salida distinta de 0 es rápida, y lo demás se intenta.
        self.docker(lambda a: self.R(returncode=1, stderr="no"))
        avisos = self.demonio.quitar_demonios(self.d, interrumpido=True)
        self.assertEqual(len(self.llamadas), 3)
        self.assertEqual(len(avisos), 3)

    def test_correr_interrumpido_lo_dice(self):
        vistos = []
        antes = (self.demonio.quitar_demonios, self.demonio._correr)
        self.demonio.quitar_demonios = lambda d, interrumpido=False: vistos.append(interrumpido) or []

        def interrumpir(*a):
            raise KeyboardInterrupt()

        self.demonio._correr = interrumpir
        try:
            with self.assertRaises(KeyboardInterrupt):
                self.demonio.correr(self.d, hilos=1)
        finally:
            self.demonio.quitar_demonios, self.demonio._correr = antes
        self.assertEqual(vistos, [True])


class Enlaces(unittest.TestCase):
    """pruebas/mutar_comprobar_enlaces.py (su corredor, pruebas/corredor_enlaces.py): la línea base antes de mutar, solo la prueba de cada
    mutante, y solo una aserción que falla cuenta como muerto (nunca cualquier salida distinta de 0).
    Con un comprobador y unas pruebas de mentira, corridos de verdad."""

    SCRIPT = "def f():\n    return 0\n\n\nif __name__ == \"__main__\":\n    raise SystemExit(f())\n"
    PRUEBAS = (
        "import os\nimport subprocess\nimport sys\nimport unittest\n"
        "S = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), \"scripts\","
        " \"comprobar-enlaces.py\")\n\n\n"
        "class C(unittest.TestCase):\n"
        "    def test_sale_cero(self):\n"
        "        r = subprocess.run([sys.executable, \"-B\", S], capture_output=True)\n"
        "        self.assertEqual(r.returncode, 0)\n\n"
        "    def test_otra(self):\n"
        "        self.assertTrue(os.environ.get(\"NO_EXISTE_NUNCA_ESTO\"))\n")

    def setUp(self):
        import corredor_enlaces as e
        self.e = e
        self.wt = tempfile.mkdtemp(prefix="enlaces-wt-")
        self.addCleanup(subprocess.run, ["rm", "-rf", self.wt], check=True)
        os.makedirs(os.path.join(self.wt, "scripts"))
        os.makedirs(os.path.join(self.wt, "pruebas"))
        self.escribir("scripts/comprobar-enlaces.py", self.SCRIPT)
        self.escribir("pruebas/test_falso.py", self.PRUEBAS)
        antes = (e.PRUEBA_DEL_COMPROBADOR, e.raiz_por_omision)
        e.PRUEBA_DEL_COMPROBADOR = "test_falso.py"
        e.raiz_por_omision = lambda: self.wt
        self.M = {"sale 1": ("    return 0\n", "    return 1\n", "C.test_sale_cero"),
               "no compila": ("    return 0\n", "    return (\n", "C.test_sale_cero"),
               "otra prueba": ("    return 0\n", "    return 0  # nada\n", "C.test_sale_cero")}
        self.M_PRUEBAS = {
            "la prueba lanza": ("pruebas/test_falso.py", "        self.assertEqual(r.returncode, 0)\n",
                                "        raise KeyError(r.returncode)\n",
                                "test_falso.py:C.test_sale_cero"),
            "la prueba no se importa": ("pruebas/test_falso.py", "import subprocess\n",
                                        "import subprocess_que_no_existe\n",
                                        "test_falso.py:C.test_sale_cero")}

        def restaurar():
            e.PRUEBA_DEL_COMPROBADOR, e.raiz_por_omision = antes
        self.addCleanup(restaurar)

    def escribir(self, rel, texto):
        with open(os.path.join(self.wt, rel), "w", encoding="utf-8") as fh:
            fh.write(texto)

    def main(self, *nombres):
        salida = io.StringIO()
        with contextlib.redirect_stdout(salida):
            codigo = self.e.main(list(nombres), self.M, self.M_PRUEBAS)
        return codigo, salida.getvalue()

    def test_solo_una_asercion_que_falla_es_muerto(self):
        v = self.e.veredicto
        self.assertEqual(v({"corridas": 1, "fallos": [["a.C.t", "AssertionError: 1 != 0"]],
                            "errores": []})[0], "MUERTO")
        self.assertEqual(v({"corridas": 1, "fallos": [], "errores": [["a.C.t", "KeyError: 1"]]})[0],
                         "ERROR")
        self.assertEqual(v({"carga": "ModuleNotFoundError: x"})[0], "NO VIABLE")
        self.assertEqual(v({"corridas": 0, "fallos": [], "errores": []})[0], "ERROR")
        self.assertEqual(v({"corridas": 1, "fallos": [], "errores": []})[0], "VIVO")

    def test_cada_mutante_con_su_veredicto_de_verdad(self):
        codigo, salida = self.main()

        def de(nombre):
            return next((l.split(f" {nombre}: ")[0].strip() for l in salida.splitlines()
                         if f" {nombre}: " in l), None)

        # Una prueba que cae porque el script sale con 1: muerto, por la aserción.
        self.assertEqual(de("sale 1"), "MUERTO", salida)
        # Un comprobador que no compila también saldría distinto de 0 y la aserción caería: no viable.
        self.assertEqual(de("no compila"), "NO VIABLE", salida)
        # Solo corre su prueba: test_otra, que cae siempre, no lo mata.
        self.assertEqual(de("otra prueba"), "VIVO", salida)
        # La prueba lanza otra excepción: no es una aserción.
        self.assertEqual(de("la prueba lanza"), "ERROR", salida)
        self.assertEqual(de("la prueba no se importa"), "NO VIABLE", salida)
        self.assertEqual(codigo, 1)
        self.assertIn("sin mutar: pasan las 1 pruebas nombradas", salida)

    def test_sin_mutar_la_prueba_tiene_que_pasar(self):
        # Si la prueba ya cae sin mutar, ningún mutante se corre (todos saldrían MUERTO).
        self.M, self.M_PRUEBAS = {"sale 1": ("    return 0\n", "    return 1\n", "C.test_otra")}, {}
        codigo, salida = self.main()
        self.assertEqual(codigo, 1)
        self.assertIn("la línea base no pasa", salida)
        self.assertFalse([l for l in salida.splitlines() if l.startswith("MUERTO")], salida)

    def test_una_prueba_nombrada_que_no_existe_no_pasa_la_linea_base(self):
        self.M, self.M_PRUEBAS = {"sale 1": ("    return 0\n", "    return 1\n", "C.test_no_existe")}, {}
        codigo, salida = self.main()
        self.assertEqual(codigo, 1)
        self.assertIn("la línea base no pasa", salida)


class CambiadosDesde(unittest.TestCase):
    """Con git de verdad: lo de los commits, lo que no está en un commit, lo nuevo, y un renombrado
    con su nombre viejo y el nuevo."""

    def test_un_renombrado_sale_con_los_dos_nombres(self):
        raiz = tempfile.mkdtemp(prefix="raiz-")
        self.addCleanup(subprocess.run, ["rm", "-rf", raiz], check=True)
        g = lambda *a: subprocess.run(["git", "-C", raiz, *a], check=True, capture_output=True)
        g("init", "-q")
        g("config", "user.email", "x@y.z")
        g("config", "user.name", "x")
        os.makedirs(os.path.join(raiz, "p"))
        for rel in ("p/a.test.ts", "p/quieto.ts", "p/tocado.ts"):
            with open(os.path.join(raiz, rel), "w", encoding="utf-8") as fh:
                fh.write("".join(f"línea {i} de {rel}\n" for i in range(20)))
        g("add", "-A")
        g("commit", "-q", "-m", "base")
        g("branch", "base")
        g("mv", "p/a.test.ts", "p/b.test.ts")
        with open(os.path.join(raiz, "p/b.test.ts"), "a", encoding="utf-8") as fh:
            fh.write("una más\n")
        g("commit", "-q", "-am", "renombrar")
        with open(os.path.join(raiz, "p/tocado.ts"), "a", encoding="utf-8") as fh:
            fh.write("sin commit\n")
        with open(os.path.join(raiz, "p/nuevo.ts"), "w", encoding="utf-8") as fh:
            fh.write("nuevo\n")
        antes = base.RAIZ
        base.RAIZ = raiz
        try:
            cambios = base.cambiados_desde("base")
        finally:
            base.RAIZ = antes
        self.assertEqual(cambios, {"p/a.test.ts", "p/b.test.ts", "p/tocado.ts", "p/nuevo.ts"})


if __name__ == "__main__":
    unittest.main()
