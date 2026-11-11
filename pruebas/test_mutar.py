# SPDX-License-Identifier: GPL-3.0-or-later
"""Pruebas de lo que hace barato al corredor de mutantes sin que pruebe menos (pruebas/mutar_mae_org.py,
que también usa pruebas/mutar_demonio.py): la foto de la copia de trabajo, la línea base de pruebas
que pasan, los ficheros de prueba que mataron a un mutante y la elección con --desde; y de lo que lo
hace correr varios a la vez sin mentir: los hilos de cada suite, los canarios, la siembra de cada
llamada y cómo se para (un fallo o un Ctrl-C).

Cada prueba está pensada para caer si se quita el mecanismo que nombra; se comprueba rompiéndolo.
Solo biblioteca estándar.
"""

import contextlib
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest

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

    def test_que_deje_de_pasar_una_prueba_de_sin_mutar_es_un_error(self):
        self.assertIsNone(base.menos_pruebas("unidad", {"a", "b", "c"}))  # sin mutar: la apunta
        self.assertIsNone(base.menos_pruebas("unidad", {"a", "b", "c"}))
        self.assertIn("no pasaron 1", base.menos_pruebas("unidad", {"a", "b"}))
        # Una que desaparece y otra que aparece: el número es el mismo, pero falta una.
        self.assertIn("p. ej. c", base.menos_pruebas("unidad", {"a", "b", "d"}))
        self.assertIsNone(base.menos_pruebas("navegador", {"x"}))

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


class QuienLoMato(unittest.TestCase):
    def test_los_ficheros_que_cayeron_de_vitest_y_playwright(self):
        d = tempfile.mkdtemp(prefix="copia-")
        self.addCleanup(subprocess.run, ["rm", "-rf", d], check=True)
        with open(os.path.join(d, "vitest-relacionadas.json"), "w", encoding="utf-8") as fh:
            json.dump({"testResults": [
                {"name": os.path.join(d, "pruebas/unidad/a.test.ts"),
                 "assertionResults": [{"status": "failed"}]},
                {"name": os.path.join(d, "pruebas/unidad/b.test.ts"),
                 "assertionResults": [{"status": "passed"}]},
            ]}, fh)
        with open(os.path.join(d, "playwright.json"), "w", encoding="utf-8") as fh:
            json.dump({"suites": [{"suites": [{"specs": [
                {"file": "entorno/editor.spec.ts", "tests": [{"status": "unexpected"}]},
                {"file": "otro.spec.ts", "tests": [{"status": "expected"}]},
            ]}]}]}, fh)
        self.assertEqual(base.ficheros_que_caen(d),
                         ["navegador:editor.spec.ts", "pruebas/unidad/a.test.ts"])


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
    REGISTRO = {"uno": ["pruebas/unidad/almacen.test.ts"], "dos": ["pruebas/unidad/editor.test.ts"],
                "tres": ["navegador:editor.spec.ts"], "cuatro": ["pruebas/unidad/lista-kb.test.ts"],
                "vacio": [], "perdido": ["pruebas/unidad/no-existe.test.ts"]}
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


class Registro(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="registro-")
        self.registro = os.path.join(self.dir, "sub", "m.json")

    def tearDown(self):
        subprocess.run(["rm", "-rf", self.dir], check=True)

    def leer(self):
        return base.leer_json(self.registro) or {}

    def test_apuntar_y_olvidar(self):
        base.apuntar_matanza(self.registro, "uno", ["pruebas/unidad/almacen.test.ts"])
        self.assertEqual(self.leer(), {"uno": ["pruebas/unidad/almacen.test.ts"]})
        # Un mutante que no sale MUERTO pierde su registro: la siguiente pasada con --desde lo corre.
        base.olvidar_matanza(self.registro, "uno")
        self.assertEqual(self.leer(), {})

    def test_sin_asesinos_no_queda_registro(self):
        base.apuntar_matanza(self.registro, "uno", ["pruebas/unidad/almacen.test.ts"])
        base.apuntar_matanza(self.registro, "uno", [])
        self.assertEqual(self.leer(), {})

    def test_la_ultima_linea_dice_que_se_corrio_y_como(self):
        M = {"a": ("f", "x", "y"), "b": ("g", "x", "y")}
        for argv, modo in (([], "pasada entera"), (["a"], "nombrados"),
                           (["--desde", "origin/main"], "--desde origin/main"),
                           (["--desde", "origin/main", "a"], "--desde origin/main")):
            self.assertEqual(base.leer_argumentos(argv, M)[2], modo, argv)
        self.assertEqual(base.final([], 1, 336, "nombrados"),
                         "vivos o con error: [] (1 de 336 mutantes; nombrados)")
        self.assertEqual(base.final(["x"], 336, 336, "pasada entera"),
                         "vivos o con error: ['x'] (336 de 336 mutantes; pasada entera)")


class MutarOlvida(unittest.TestCase):
    """mutar(), en los dos corredores: un mutante que no sale MUERTO (VIVO, o su fragmento ya no está)
    pierde su registro, y la siguiente pasada con --desde lo corre."""

    def probar(self, modulo, correr_falso):
        dir_ = tempfile.mkdtemp(prefix="mutar-")
        self.addCleanup(subprocess.run, ["rm", "-rf", dir_], check=True)
        registro = os.path.join(dir_, "m.json")
        base.escribir_registro(registro, {"vivo": ["pruebas/unidad/almacen.test.ts"],
                                          "sin fragmento": ["pruebas/unidad/almacen.test.ts"]})

        def copia():
            d = tempfile.mkdtemp(prefix="copia-", dir=dir_)
            with open(os.path.join(d, "f.txt"), "w", encoding="utf-8") as fh:
                fh.write("uno\n")
            return d

        antes = {k: getattr(modulo, k) for k in ("M", "REGISTRO", "copia", "correr")}
        modulo.M = {"vivo": ("f.txt", "uno", "dos"), "sin fragmento": ("f.txt", "nada", "x")}
        modulo.REGISTRO = registro
        modulo.copia = copia
        modulo.correr = correr_falso
        try:
            malos, canarios_mal = modulo.mutar(["vivo", "sin fragmento"])
        finally:
            for k, v in antes.items():
                setattr(modulo, k, v)
        self.assertEqual(malos, ["vivo", "sin fragmento"])
        self.assertEqual(canarios_mal, [])
        self.assertEqual(base.leer_json(registro), {})

    def test_mae_org(self):
        self.probar(base, lambda d, *a, **k: ([], []))

    def test_demonio(self):
        import mutar_demonio
        self.probar(mutar_demonio, lambda d, *a, **k: ([], [], []))


class EnParalelo(unittest.TestCase):
    """Varios mutantes a la vez: de verdad a la vez, cada uno con sus puertos, el resultado en el orden
    pedido y el registro al día."""

    def test_trabajos(self):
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

        def correr(d, nombre, fichero, asesinos):
            with cerrojo:
                n = next(cuantos)
            if n < 8:
                barrera.wait()
            with open(os.path.join(d, fichero), encoding="utf-8") as fh:
                self.assertEqual(fh.read(), "dos\n")  # cada copia, con su mutante
            if nombre in ("m1", "m5"):
                return [], []  # VIVO
            with open(os.path.join(d, "vitest-x.json"), "w", encoding="utf-8") as fh:
                json.dump({"testResults": [{"name": os.path.join(d, "pruebas/unidad/x.test.ts"),
                                            "assertionResults": [{"status": "failed"}]}]}, fh)
            return ["unidad (x)"], []

        orden = ["m7", "sin", "m1", "m0", "m2", "m3", "m4", "m5", "m6"]
        malos, _ = base.ejecutar_mutantes(orden, M, registro, copia, correr, 8)
        self.assertEqual(malos, ["sin", "m1", "m5"])
        datos = base.leer_json(registro)
        self.assertEqual(sorted(datos), ["m0", "m2", "m3", "m4", "m6", "m7"])
        self.assertEqual(datos["m0"], ["pruebas/unidad/x.test.ts"])
        self.assertEqual(os.listdir(dir_), ["m.json"], "quedan copias")

    def test_primero_el_que_lo_mato_y_solo_unitarias_que_existen(self):
        d = tempfile.mkdtemp(prefix="copia-")
        self.addCleanup(subprocess.run, ["rm", "-rf", d], check=True)
        os.makedirs(os.path.join(d, "pruebas", "unidad"))
        os.makedirs(os.path.join(d, "pruebas", "entorno"))
        open(os.path.join(d, "pruebas", "unidad", "a.test.ts"), "w").close()
        # Existe, pero es del entorno (necesita el demonio): no va primero.
        open(os.path.join(d, "pruebas", "entorno", "e.test.ts"), "w").close()
        llamadas = []

        def ejecutar(args, cwd, env, plazo, registro=None):
            llamadas.append(args)
            with open(args[-1].split("=", 1)[1], "w", encoding="utf-8") as fh:
                json.dump({"numFailedTests": 1, "testResults": [
                    {"name": os.path.join(d, "pruebas/unidad/a.test.ts"),
                     "assertionResults": [{"status": "failed", "title": "t"}]}]}, fh)
            return True

        antes = base.ejecutar
        base.ejecutar = ejecutar
        try:
            caidas = base.asesinos_primero(d, ["pruebas/unidad/a.test.ts",
                                               "pruebas/unidad/no-esta.test.ts",
                                               "pruebas/entorno/e.test.ts",
                                               "navegador:x.spec.ts"], {}, 1)
            nada = base.asesinos_primero(d, ["pruebas/entorno/e.test.ts"], {}, 1)
        finally:
            base.ejecutar = antes
        self.assertEqual(len(llamadas), 1)
        self.assertIn("pruebas/unidad/a.test.ts", llamadas[0])
        self.assertNotIn("pruebas/unidad/no-esta.test.ts", llamadas[0])
        self.assertNotIn("pruebas/entorno/e.test.ts", llamadas[0])
        self.assertTrue(caidas and caidas[0].startswith("unidad ("))
        self.assertEqual(nada, [])


class EjecutarFalso:
    """En lugar de base.ejecutar: apunta cada llamada (la orden y su entorno) y escribe el informe
    JSON que toca, con una prueba que pasa, o que cae en las llamadas de `caen` (por su número)."""

    def __init__(self, d, caen=()):
        self.d, self.caen, self.llamadas = d, set(caen), []

    def __call__(self, args, cwd, env, plazo, registro=None):
        falla = len(self.llamadas) in self.caen
        self.llamadas.append((list(args), dict(env)))
        if "vitest" in args:
            salida = next(a.split("=", 1)[1] for a in args if a.startswith("--outputFile"))
            datos = {"numTotalTests": 1, "numFailedTests": int(falla), "success": not falla,
                     "testResults": [{"name": os.path.join(self.d, "pruebas/unidad/a.test.ts"),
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
        return [a for a, _ in self.llamadas]


class Suites(unittest.TestCase):
    """Lo que corre cada mutante, en los dos corredores, con base.ejecutar de mentira: qué va
    primero, con cuántos hilos y con qué entorno."""

    def setUp(self):
        import mutar_demonio
        self.demonio = mutar_demonio
        self.d = tempfile.mkdtemp(prefix="copia-")
        self.addCleanup(subprocess.run, ["rm", "-rf", self.d], check=True)
        os.makedirs(os.path.join(self.d, "pruebas", "unidad"))
        open(os.path.join(self.d, "pruebas", "unidad", "a.test.ts"), "w").close()
        antes = (base.ejecutar, dict(base.LINEA_BASE), mutar_demonio.quitar_demonios, base.FOTO)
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
        self.addCleanup(restaurar)

    def falso(self, caen=()):
        base.ejecutar = EjecutarFalso(self.d, caen)
        return base.ejecutar

    def correr_mae_org(self, **k):
        return base.correr(self.d, "src/x.ts", ["pruebas/unidad/a.test.ts"], **k)

    def correr_demonio(self, siembra_mutada=False, **k):
        return self.demonio.correr(self.d, siembra_mutada, "src/x.ts", ["pruebas/unidad/a.test.ts"],
                                   **k)[:2]

    def test_primero_el_fichero_que_lo_mato(self):
        for nombre, correr in (("mae-org", self.correr_mae_org), ("demonio", self.correr_demonio)):
            e = self.falso(caen={0})
            caidas, errores = correr(hilos=1)
            self.assertEqual(e.ordenes()[0][-7:-5], ["run", "pruebas/unidad/a.test.ts"], nombre)
            self.assertEqual(len(e.llamadas), 1, nombre)  # cayó: nada más
            self.assertTrue(caidas and not errores, nombre)

    def test_cada_vitest_y_cada_playwright_con_sus_hilos(self):
        for nombre, correr, cuantas in (("mae-org", self.correr_mae_org, 4),
                                        ("demonio", self.correr_demonio, 5)):
            e = self.falso()
            self.assertEqual(correr(hilos=3), ([], []), nombre)
            # Todas corrieron: asesinos, relacionadas, unidad, (entorno,) navegador.
            self.assertEqual(len(e.llamadas), cuantas, nombre)
            for orden, env in e.llamadas:
                # Y la caché de Vite, de la copia: en node_modules/.vite se pisarían.
                self.assertEqual(env.get("MAE_WEB_VITE_CACHE"),
                                 os.path.join(self.d, ".cache", "vite"), (nombre, orden))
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
            e = self.falso()
            self.correr_demonio(hilos=1)
            self.assertEqual(len(e.llamadas), 5)
            for orden, env in e.llamadas:
                self.assertEqual(env.get("MAE_WEB_SEMILLA"), semilla, orden)
            self.assertEqual(dict(os.environ), proceso)
            # Un mutante de la propia siembra: la de su copia (entorno.sh, sin MAE_WEB_SEMILLA).
            e = self.falso()
            self.correr_demonio(siembra_mutada=True, hilos=1)
            self.assertEqual(len(e.llamadas), 5)
            for orden, env in e.llamadas:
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


class Mutantes(unittest.TestCase):
    """ejecutar_mutantes: el registro llega a correr_fn, los canarios, y cómo se para."""

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="mutantes-")
        self.addCleanup(subprocess.run, ["rm", "-rf", self.dir], check=True)
        self.registro = os.path.join(self.dir, "m.json")
        self.M = {f"m{i}": ("f.txt", "uno", "dos") for i in range(6)}

    def copia(self):
        d = tempfile.mkdtemp(prefix="copia-", dir=self.dir)
        with open(os.path.join(d, "f.txt"), "w", encoding="utf-8") as fh:
            fh.write("uno\n")
        return d

    def matar(self, d):
        """Deja en `d` el informe de una prueba que cae (para ficheros_que_caen)."""
        with open(os.path.join(d, "vitest-x.json"), "w", encoding="utf-8") as fh:
            json.dump({"testResults": [{"name": os.path.join(d, "pruebas/unidad/x.test.ts"),
                                        "assertionResults": [{"status": "failed"}]}]}, fh)
        return ["unidad (x)"], []

    def test_el_registro_llega_a_correr_fn(self):
        base.escribir_registro(self.registro, {"m0": ["pruebas/unidad/almacen.test.ts",
                                                      "pruebas/unidad/no-existe.test.ts"]})
        vistos = {}

        def correr(d, nombre, fichero, asesinos):
            vistos[nombre] = asesinos
            return self.matar(d)

        base.ejecutar_mutantes(["m0", "m1"], self.M, self.registro, self.copia, correr, 2)
        # El que existe, sí; el que ya no está, no.
        self.assertEqual(vistos, {"m0": ["pruebas/unidad/almacen.test.ts"], "m1": []})

    def test_los_canarios_al_principio_en_medio_y_al_final(self):
        self.assertEqual(base.con_canarios(["a", "b", "c", "d", "e", "f"], 3, 2),
                         [(None, 1), ("a", None), ("b", None), (None, 2), ("c", None),
                          ("d", None), (None, 3), ("e", None), ("f", None)])
        self.assertEqual(base.con_canarios(["a", "b"], 2, 1),
                         [(None, 1), ("a", None), (None, 2), ("b", None)])
        self.assertEqual(base.con_canarios(["a", "b"], 1, 1), [(None, 1), ("a", None), ("b", None)])
        self.assertEqual(base.con_canarios(["a"], 0, 1), [("a", None)])
        # Con menos mutantes que huecos, todos al principio: es cuando la cola está llena.
        self.assertEqual(base.con_canarios(["a", "b"], 2, 8),
                         [(None, 1), (None, 2), ("a", None), ("b", None)])
        self.assertEqual([base.canarios_para(t, n) for t, n in ((8, 300), (2, 300), (8, 1), (1, 5))],
                         [3, 2, 1, 1])

    def test_el_ultimo_canario_corre_con_la_cola_llena(self):
        # Por qué: el último canario tiene que ver la carga de toda la pasada. Detrás de él quedan
        # `trabajos` mutantes: mientras corre, los otros huecos siguen llenos.
        for n, trabajos in ((300, 8), (20, 8), (9, 2), (40, 3)):
            cola = base.con_canarios([f"m{i}" for i in range(n)], 3, trabajos)
            ultimo = max(i for i, (nombre, _) in enumerate(cola) if nombre is None)
            self.assertEqual(len(cola) - 1 - ultimo, trabajos, (n, trabajos))

    def test_un_canario_que_no_pasa_hace_la_pasada_no_fiable(self):
        llamadas = []

        def correr(d, nombre, fichero, asesinos):
            llamadas.append((nombre, fichero, asesinos))
            if fichero is None:
                with open(os.path.join(d, "f.txt"), encoding="utf-8") as fh:
                    self.assertEqual(fh.read(), "uno\n")  # sin mutar
                # El segundo canario cae (por la carga, digamos); los otros pasan.
                return (["unidad (plazo)"], []) if nombre.startswith("canario 2") else ([], [])
            return self.matar(d)

        malos, no_fiable = base.ejecutar_mutantes(list(self.M), self.M, self.registro, self.copia,
                                                  correr, 3, canarios=3)
        self.assertEqual(malos, [])
        self.assertEqual(len(no_fiable), 1)
        self.assertIn("canario 2 de 3", no_fiable[0])
        # Cada canario corre todo: ni el fichero mutado ni asesinos (ningún atajo).
        canarios = [(f, a) for n, f, a in llamadas if n.startswith("canario")]
        self.assertEqual(canarios, [(None, [])] * 3)
        # Los MUERTO de una pasada no fiable no quedan en el registro (--desde los correrá).
        self.assertEqual(base.leer_json(self.registro) or {}, {})
        linea = base.final(malos, 6, 6, "pasada entera", no_fiable)
        self.assertTrue(linea.startswith("NO FIABLE (1:"), linea)
        self.assertTrue(linea.endswith("vivos o con error: [] (6 de 6 mutantes; pasada entera)"))

    def test_el_canario_que_cae_deja_sus_informes(self):
        # Por qué: el canario dice qué prueba cayó, no por qué; la copia se borra al acabar, y con
        # ella el informe con el error. Sin él, una prueba inestable no se arregla de raíz.
        guardados = os.path.join(self.dir, "canarios-fallidos")
        antes = base.CANARIOS_FALLIDOS
        base.CANARIOS_FALLIDOS = guardados
        self.addCleanup(setattr, base, "CANARIOS_FALLIDOS", antes)

        def correr(d, nombre, fichero, asesinos):
            if fichero is None:
                with open(os.path.join(d, "playwright.json"), "w", encoding="utf-8") as fh:
                    fh.write('{"errores": "el de verdad"}')
                with open(os.path.join(d, "f.txt.log"), "w", encoding="utf-8") as fh:
                    fh.write("lo que escribió\n")
                with open(os.path.join(d, "package.json"), "w", encoding="utf-8") as fh:
                    fh.write("{}")  # del proyecto: no es un informe
                return (["navegador (x)"], []) if nombre.startswith("canario 2") else ([], [])
            return self.matar(d)

        malos, no_fiable = base.ejecutar_mutantes(list(self.M), self.M, self.registro, self.copia,
                                                  correr, 3, canarios=3)
        self.assertEqual(len(no_fiable), 1)
        dirs = os.listdir(guardados)
        self.assertEqual(len(dirs), 1, dirs)  # sólo el que cayó
        self.assertTrue(dirs[0].startswith("canario_2_de_3"), dirs)
        destino = os.path.join(guardados, dirs[0])
        self.assertEqual(sorted(os.listdir(destino)), ["f.txt.log", "playwright.json"])
        with open(os.path.join(destino, "playwright.json"), encoding="utf-8") as fh:
            self.assertEqual(fh.read(), '{"errores": "el de verdad"}')
        # La línea dice dónde.
        self.assertIn(f"; informes: {destino}", no_fiable[0])

    def test_con_los_canarios_bien_el_registro_queda(self):
        malos, no_fiable = base.ejecutar_mutantes(
            list(self.M), self.M, self.registro, self.copia,
            lambda d, n, f, a: ([], []) if f is None else self.matar(d), 3, canarios=3)
        self.assertEqual((malos, no_fiable), ([], []))
        self.assertEqual(sorted(base.leer_json(self.registro)), sorted(self.M))

    def test_los_muerto_solo_al_final_y_los_vivo_en_seguida(self):
        # Mientras corre el último, lo que hay en el registro es lo que dejaría un SIGKILL ahí: ningún
        # MUERTO de esta pasada, y el VIVO ya sin el suyo (si no, --desde se lo saltaría).
        import time
        base.escribir_registro(self.registro, {"m1": ["pruebas/unidad/almacen.test.ts"]})
        visto = []

        def correr(d, nombre, fichero, asesinos):
            if nombre == "m1":
                return [], []  # VIVO
            if nombre == "m3":
                # El principal recoge lo de m0..m2 a su paso: se espera a que haya recogido m1.
                limite = time.monotonic() + 5
                while "m1" in (base.leer_json(self.registro) or {}) and time.monotonic() < limite:
                    time.sleep(0.01)
                visto.append(base.leer_json(self.registro))
            return self.matar(d)

        M = {n: self.M[n] for n in ("m0", "m1", "m2", "m3")}
        base.ejecutar_mutantes(list(M), M, self.registro, self.copia, correr, 1)
        self.assertEqual(visto, [{}])
        self.assertEqual(sorted(base.leer_json(self.registro)), ["m0", "m2", "m3"])

    def test_parada_antes_de_que_todos_los_canarios_digan_bien(self):
        # Un hilo, dos canarios (al principio y con 1 detrás): m0 y m1 mueren, m2 se interrumpe
        # antes del segundo canario. No se sabe si la pasada era fiable: sus MUERTO no quedan.
        def correr(d, nombre, fichero, asesinos):
            if nombre == "m2":
                raise KeyboardInterrupt()
            return ([], []) if fichero is None else self.matar(d)

        M = {n: self.M[n] for n in ("m0", "m1", "m2", "m3")}
        with self.assertRaises(KeyboardInterrupt):
            base.ejecutar_mutantes(list(M), M, self.registro, self.copia, correr, 1, canarios=2)
        self.assertEqual(base.leer_json(self.registro) or {}, {})

    def test_los_avisos_se_imprimen_en_el_hilo_principal(self):
        import contextlib
        import io
        import threading
        hilos = []
        salida = io.StringIO()

        class Salida(io.StringIO):
            def write(self, t):
                hilos.append(threading.current_thread() is threading.main_thread())
                return salida.write(t)

        with contextlib.redirect_stdout(Salida()):
            base.ejecutar_mutantes(["m0"], self.M, self.registro, self.copia,
                                   lambda d, n, f, a: ([], [], ["aviso: algo"]), 2, canarios=1)
        self.assertIn("aviso: algo", salida.getvalue())
        self.assertTrue(all(hilos), "se imprimió desde un hilo de los mutantes")


class Parar(unittest.TestCase):
    """Un fallo o un Ctrl-C para la pasada en seguida: no empieza nada más, las suites en curso se
    matan (su grupo de procesos entero) y no se sale hasta que los hilos han parado."""

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="parar-")
        self.addCleanup(subprocess.run, ["rm", "-rf", self.dir], check=True)
        self.registro = os.path.join(self.dir, "m.json")
        self.M = {f"m{i}": ("f.txt", "uno", "dos") for i in range(6)}
        antes = base.GRACIA
        base.GRACIA = 1
        self.addCleanup(setattr, base, "GRACIA", antes)
        self.addCleanup(base._PARANDO.clear)
        self.addCleanup(self.limpiar_grupos)
        # Los Ctrl-C de estas pruebas (SIGINT al hilo principal) solo valen dentro de `ctrl_c`: uno
        # que llegue fuera (un mutante a mano que sale antes) se apunta y la prueba cae, en vez de
        # tumbar unittest entero con un KeyboardInterrupt suelto.
        import signal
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

    def listo(self):
        """Un fichero que la orden crea cuando está lista (con su `trap` puesto)."""
        marca = tempfile.mkdtemp(prefix="listo-")  # fuera de self.dir, que tiene que quedar vacío
        self.addCleanup(subprocess.run, ["rm", "-rf", marca], check=True)
        return os.path.join(marca, "listo"), marca

    def esperar(self, ruta, segundos=10):
        import time
        limite = time.monotonic() + segundos
        while not os.path.exists(ruta) and time.monotonic() < limite:
            time.sleep(0.01)
        self.assertTrue(os.path.exists(ruta), ruta)

    @contextlib.contextmanager
    def ctrl_c(self, cuando):
        """Mientras dura: SIGINT al hilo principal (un Ctrl-C), una vez, cuando `cuando()` sea
        verdad. Al salir se desarma antes que nada: lo que llegue después se apunta como tarde."""
        import signal
        import threading
        fin = threading.Event()

        def hilo():
            while not fin.wait(0.01):
                if cuando():
                    signal.pthread_kill(threading.main_thread().ident, signal.SIGINT)
                    return

        t = threading.Thread(target=hilo)
        self.armado = True
        t.start()
        try:
            yield
        finally:
            self.armado = False
            fin.set()
            t.join()

    def copia(self):
        d = tempfile.mkdtemp(prefix="copia-", dir=self.dir)
        with open(os.path.join(d, "f.txt"), "w", encoding="utf-8") as fh:
            fh.write("uno\n")
        return d

    def esperar_grupo(self):
        """El grupo de la suite que corre en otro hilo, en cuanto está."""
        import time
        limite = time.monotonic() + 10
        while time.monotonic() < limite:
            with base._CERROJO_GRUPOS:
                if base._GRUPOS:
                    return next(iter(base._GRUPOS))
            time.sleep(0.01)
        self.fail("la suite no empezó")

    def test_un_fallo_no_deja_empezar_a_los_demas(self):
        # Un hilo. m0 sale VIVO y, mientras el principal imprime su línea (aquí, retenido hasta que
        # m1 ha fallado), el hilo, libre, coge m2: el principal aún no sabe nada. Solo lo para que m1
        # pusiera _PARANDO antes de acabar, y que cada tarea lo mire al empezar.
        import contextlib
        import io
        import threading
        llamadas = []
        fallo, empezo = threading.Event(), threading.Event()

        def correr(d, nombre, fichero, asesinos):
            llamadas.append(nombre)
            if nombre == "m0":
                return [], []
            if nombre == "m1":
                fallo.set()
                raise RuntimeError("roto")
            empezo.set()
            return [], []

        class Salida(io.StringIO):
            def write(self, t):
                if t.startswith("VIVO   m0"):
                    fallo.wait(5)
                    empezo.wait(1)  # si m2 va a empezar, le da tiempo (si no, espera de balde)
                return super().write(t)

        with contextlib.redirect_stdout(Salida()), self.assertRaisesRegex(RuntimeError, "roto"):
            base.ejecutar_mutantes(list(self.M), self.M, self.registro, self.copia, correr, 1)
        self.assertEqual(llamadas, ["m0", "m1"])
        self.assertEqual(os.listdir(self.dir), [], "quedan copias")
        self.assertFalse(base._PARANDO.is_set())

    def test_otro_ctrl_c_mientras_dice_que_para_no_deja_la_cola_andando(self):
        # El primer Ctrl-C llega al principal mientras imprime lo de m0; el segundo, mientras dice
        # «parando». Antes de imprimir nada, la cola ya está parada: de m2 en adelante no empieza
        # ninguno. m1 (el único hilo lo coge al acabar m0) sigue corriendo hasta que se para la
        # pasada; si no se para, a los 5 s.
        import contextlib
        import io
        llamadas = []

        def correr(d, nombre, fichero, asesinos):
            llamadas.append(nombre)
            if nombre == "m1":
                base._PARANDO.wait(5)
            return [], []

        class Salida(io.StringIO):
            def write(self, t):
                if t.startswith(("VIVO   m0", "parando")):
                    raise KeyboardInterrupt()
                return super().write(t)

        with contextlib.redirect_stdout(Salida()), self.assertRaises(KeyboardInterrupt):
            base.ejecutar_mutantes(list(self.M), self.M, self.registro, self.copia, correr, 1)
        self.assertLessEqual(set(llamadas), {"m0", "m1"}, llamadas)

    def test_el_fallo_de_verdad_y_no_el_parado_de_otro(self):
        # m1 ve la pasada parada (su suite siguiente no empieza) antes de que llegue el fallo de m0:
        # lo que sale tiene que ser el fallo, no el Parado.
        import threading
        import time
        parado = threading.Event()

        def correr(d, nombre, fichero, asesinos):
            if nombre == "m1":
                parado.set()
                raise base.Parado()
            parado.wait(5)
            time.sleep(0.3)  # lo bastante para que el principal recoja antes lo de m1
            raise RuntimeError("roto")

        with self.assertRaisesRegex(RuntimeError, "roto"):
            base.ejecutar_mutantes(["m0", "m1"], self.M, self.registro, self.copia, correr, 2)

    def parar_con(self, preparar, despues="exec sleep 30", otro_ctrl_c=False):
        """Un mutante corre `sh -c "PREPARAR touch $L; DESPUES"`, con L=LISTO (con base.ejecutar);
        otro lanza KeyboardInterrupt (como un Ctrl-C) en cuanto el primero está listo (si no, la
        señal llegaría antes que su `trap`). Con `otro_ctrl_c`, un SIGINT de verdad al principal
        mientras da tiempo a las suites. Devuelve (segundos hasta salir, el grupo, si el hilo del
        primero había terminado al salir)."""
        import time
        terminado = []
        listo, _ = self.listo()
        self.ruta_listo = listo
        orden = ["sh", "-c", f'L="{listo}"; {preparar} touch "$L"; {despues}']
        armar = (self.ctrl_c(lambda: base._PARANDO.is_set() and time.sleep(0.5) is None)
                 if otro_ctrl_c else contextlib.nullcontext())

        def correr(d, nombre, fichero, asesinos):
            if nombre == "m0":
                try:
                    base.ejecutar(orden, d, None, 60)
                finally:
                    time.sleep(0.3)  # lo que tarde en recoger: ejecutar_mutantes tiene que esperarlo
                    terminado.append(True)
                return [], []
            grupo.append(self.esperar_grupo())
            self.esperar(listo)
            raise KeyboardInterrupt()

        grupo = []
        inicio = time.monotonic()
        with self.assertRaises(KeyboardInterrupt), armar:
            base.ejecutar_mutantes(["m0", "m1", "m2", "m3"], self.M, self.registro, self.copia,
                                   correr, 2)
        return time.monotonic() - inicio, grupo[0], terminado

    def test_un_ctrl_c_mata_las_suites_en_curso_y_espera_a_los_hilos(self):
        segundos, grupo, terminado = self.parar_con("")
        self.assertLess(segundos, 5)
        self.assertFalse(base._vivo(grupo), "la suite sigue viva")
        self.assertEqual(terminado, [True], "salió antes de que parara el hilo")
        self.assertEqual(os.listdir(self.dir), [], "quedan copias")
        self.assertFalse(base._PARANDO.is_set())

    def test_lo_que_no_para_con_sigterm_recibe_sigkill(self):
        segundos, grupo, _ = self.parar_con("trap '' TERM;")
        self.assertLess(segundos, 5)  # GRACIA es 1 aquí
        self.assertFalse(base._vivo(grupo), "la suite sigue viva")

    def test_primero_sigterm_para_que_la_suite_limpie(self):
        # scripts/entorno.sh quita su demonio al recibir SIGTERM; con SIGKILL directo no podría.
        segundos, grupo, _ = self.parar_con("""trap 'touch "$L.limpio"; exit 0' TERM;""",
                                            "sleep 30 & wait")
        self.assertLess(segundos, 5)
        self.assertFalse(base._vivo(grupo), "la suite sigue viva")
        self.assertTrue(os.path.exists(self.ruta_listo + ".limpio"), "no recibió SIGTERM")

    def test_otro_ctrl_c_mientras_da_tiempo_mata_ya(self):
        base.GRACIA = 60
        segundos, grupo, _ = self.parar_con("trap '' TERM;", otro_ctrl_c=True)
        self.assertLess(segundos, 10)
        self.assertFalse(base._vivo(grupo), "la suite sigue viva")

    def test_otro_ctrl_c_mientras_espera_a_los_hilos_para_la_cola_y_mata_ya(self):
        # Un hilo corre una suite que no para con SIGTERM; otra tarea espera en la cola. Un Ctrl-C
        # mientras se espera a los hilos: la cola no sigue y la suite muere ya.
        import threading
        import time
        from concurrent.futures import ThreadPoolExecutor
        listo, _ = self.listo()
        empezo = threading.Event()
        hilos = ThreadPoolExecutor(max_workers=1)
        hilos.submit(base.ejecutar, ["sh", "-c", f"trap '' TERM; touch \"{listo}\"; exec sleep 30"],
                     self.dir, None, 60)
        hilos.submit(empezo.set)
        grupo = self.esperar_grupo()
        inicio = time.monotonic()
        with self.ctrl_c(lambda: os.path.exists(listo)):
            interrumpido = base.esperar_hilos(hilos)
        self.assertTrue(interrumpido)
        self.assertLess(time.monotonic() - inicio, 10)
        self.assertFalse(base._vivo(grupo), "la suite sigue viva")
        self.assertFalse(empezo.is_set(), "la cola siguió")

    def test_un_ctrl_c_de_verdad_mientras_espera_resultados(self):
        # Otro proceso, con la pasada de verdad (ejecutar_mutantes, base.ejecutar, as_completed):
        # se le manda SIGINT como lo manda la terminal, mientras el principal espera resultados.
        import signal
        import time
        guion = f"""
import os, sys, tempfile, threading, time
sys.path.insert(0, {os.path.dirname(os.path.abspath(__file__))!r})
import mutar_mae_org as base
base.GRACIA = 1
dir_ = {self.dir!r}
M = {{f"m{{i}}": ("f.txt", "uno", "dos") for i in range(4)}}
def copia():
    d = tempfile.mkdtemp(dir=dir_)
    open(os.path.join(d, "f.txt"), "w").write("uno\\n")
    return d
def correr(d, nombre, f, a):
    base.ejecutar(["sleep", "30"], d, None, 60)
    return [], []
def avisar():
    while len(base._GRUPOS) < 2:
        time.sleep(0.01)
    print("grupos", *base._GRUPOS, flush=True)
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
            _, err = hijo.communicate(timeout=20)
        finally:
            if hijo.poll() is None:
                hijo.kill()
                hijo.wait()
        self.assertLess(time.monotonic() - inicio, 10)
        self.assertNotEqual(hijo.returncode, 0)
        self.assertIn("KeyboardInterrupt", err)
        for g in grupos:
            self.assertFalse(base._vivo(g), f"la suite {g} sigue viva")
        self.assertEqual(os.listdir(self.dir), [], "quedan copias")

    def test_un_ctrl_c_mientras_da_tiempo_a_su_suite_acaba_en_sigkill(self):
        # En el hilo principal (la copia sin mutar): el Ctrl-C llega y, mientras ejecutar da tiempo
        # a su grupo, otro (aquí, matar_grupos lanza en seguida). El grupo muere igual.
        import time
        listo, _ = self.listo()
        antes = base.matar_grupos
        grupo = []

        def matar(*a, **k):
            raise KeyboardInterrupt()

        def cuando():
            if os.path.exists(listo):
                with base._CERROJO_GRUPOS:
                    grupo.extend(base._GRUPOS)
                return True
            return False

        base.matar_grupos = matar
        inicio = time.monotonic()
        try:
            with self.assertRaises(KeyboardInterrupt), self.ctrl_c(cuando):
                base.ejecutar(["sh", "-c", f"trap '' TERM; touch \"{listo}\"; exec sleep 30"],
                              self.dir, None, 60)
        finally:
            base.matar_grupos = antes
        self.assertLess(time.monotonic() - inicio, 5)
        self.assertEqual(len(grupo), 1)
        self.assertFalse(base._vivo(grupo[0]), "la suite sigue viva")
        self.assertEqual(base._GRUPOS, set(), "el grupo sigue apuntado")

    def test_un_ctrl_c_justo_tras_lanzar_mata_el_grupo(self):
        # El Ctrl-C llega con el grupo ya lanzado y apuntado, antes de esperarlo.
        import time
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
        self.assertLess(time.monotonic() - inicio, 5)
        self.assertFalse(base._vivo(apuntados[0]), "la suite sigue viva")
        self.assertEqual(quedan, set())

    def test_el_grupo_sigue_apuntado_mientras_le_quede_un_proceso(self):
        # La suite acaba, pero deja algo en segundo plano en su grupo: parar tiene que alcanzarlo.
        import signal
        self.assertTrue(base.ejecutar(["sh", "-c", "sleep 30 & exit 0"], self.dir, None, 10))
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
        # (va en su sesión), así que lo mata ejecutar.
        import time
        grupo = []

        def cuando():
            with base._CERROJO_GRUPOS:
                grupo.extend(base._GRUPOS)
            return bool(grupo)

        inicio = time.monotonic()
        with self.assertRaises(KeyboardInterrupt), self.ctrl_c(cuando):
            base.ejecutar(["sleep", "30"], self.dir, None, 60)
        self.assertLess(time.monotonic() - inicio, 5)
        self.assertFalse(base._vivo(grupo[0]), "la suite sigue viva")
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
                    (([], []), 0, "vivos o con error: []"),
                    ((["a"], []), 1, "vivos o con error: ['a']")):
                modulo.mutar = lambda e, t, r=r: r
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
                vistos.append(hilos)
                return resultado

            antes = {k: getattr(modulo, k) for k in ("M", "REGISTRO", "copia", "correr")}
            modulo.M = {"m": ("f.txt", "uno", "dos")}
            modulo.REGISTRO = os.path.join(dir_, "m.json")
            modulo.copia, modulo.correr = copia, correr
            try:
                modulo.mutar(["m"], 4)
            finally:
                for k, v in antes.items():
                    setattr(modulo, k, v)
            # Sin mutar, el canario y el mutante: los mismos.
            self.assertEqual(vistos, [4] * 3, modulo.__name__)


class Memoria(unittest.TestCase):
    """Un proceso matado por falta de memoria hace caer una prueba: la pasada no es fiable. Con un
    cgroup de mentira (PROC_CGROUP y CGROUP_FS)."""

    def setUp(self):
        self.dir = tempfile.mkdtemp(prefix="memoria-")
        self.addCleanup(subprocess.run, ["rm", "-rf", self.dir], check=True)
        self.registro = os.path.join(self.dir, "m.json")
        cg = os.path.join(self.dir, "fs", "prueba.scope")
        os.makedirs(cg)
        self.eventos = os.path.join(cg, "memory.events")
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
        with open(self.eventos, "w", encoding="utf-8") as fh:
            fh.write(f"low 0\nhigh 0\nmax 3\noom 1\noom_kill {n}\noom_group_kill 0\n")

    def copia(self):
        d = tempfile.mkdtemp(prefix="copia-", dir=self.dir)
        with open(os.path.join(d, "f.txt"), "w", encoding="utf-8") as fh:
            fh.write("uno\n")
        return d

    def correr(self, oom_en):
        def correr(d, nombre, fichero, asesinos):
            if nombre == oom_en:
                self.oom(1)
            if fichero is None:
                return [], []
            with open(os.path.join(d, "vitest-x.json"), "w", encoding="utf-8") as fh:
                json.dump({"testResults": [{"name": os.path.join(d, "pruebas/unidad/x.test.ts"),
                                            "assertionResults": [{"status": "failed"}]}]}, fh)
            return ["unidad (x)"], []
        return correr

    def pasar(self, oom_en, trabajos=1, canarios=0):
        import contextlib
        import io
        salida = io.StringIO()
        with contextlib.redirect_stdout(salida):
            r = base.ejecutar_mutantes(list(self.M), self.M, self.registro, self.copia,
                                       self.correr(oom_en), trabajos, canarios=canarios)
        return r, salida.getvalue()

    def test_sin_falta_de_memoria_es_fiable_y_dice_el_pico(self):
        (malos, no_fiable), salida = self.pasar(None)
        self.assertEqual(no_fiable, [])
        self.assertEqual(sorted(base.leer_json(self.registro)), sorted(self.M))
        self.assertIn("memoria: pico de 3 MiB", salida)

    def test_un_oom_kill_durante_la_pasada_la_hace_no_fiable(self):
        (malos, no_fiable), salida = self.pasar("m2")
        self.assertEqual(len(no_fiable), 1)
        self.assertIn("oom_kill", no_fiable[0])
        self.assertEqual(base.leer_json(self.registro) or {}, {})  # sus MUERTO no valen
        self.assertTrue(base.final(malos, 4, 4, "x", no_fiable).startswith("NO FIABLE"))

    def test_un_oom_kill_mientras_corre_un_canario_lo_dice_el_canario(self):
        (_, no_fiable), _ = self.pasar("canario 1 de 1", canarios=1)
        self.assertTrue(any(m.startswith("MAL    canario 1 de 1") and "falta de memoria" in m
                            for m in no_fiable), no_fiable)

    def test_un_ctrl_c_mientras_dice_la_memoria_no_deja_muertos(self):
        # La pasada acabó y se para al decir el pico: aún no se sabía si era fiable.
        import contextlib
        import io

        class Salida(io.StringIO):
            def write(self, t):
                if t.startswith("memoria: pico"):
                    raise KeyboardInterrupt()
                return super().write(t)

        with contextlib.redirect_stdout(Salida()), self.assertRaises(KeyboardInterrupt):
            base.ejecutar_mutantes(list(self.M), self.M, self.registro, self.copia,
                                   self.correr(None), 1)
        self.assertEqual(base.leer_json(self.registro) or {}, {})

    def test_sin_memory_events_se_avisa(self):
        os.remove(self.eventos)
        (_, no_fiable), salida = self.pasar(None)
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
    """La copia sin mutar se borra aunque su pasada se interrumpa."""

    def probar(self, modulo):
        dir_ = tempfile.mkdtemp(prefix="sin-mutar-")
        self.addCleanup(subprocess.run, ["rm", "-rf", dir_], check=True)

        def copia():
            return tempfile.mkdtemp(prefix="copia-", dir=dir_)

        def correr(d, *a, **k):
            raise KeyboardInterrupt()

        antes = {k: getattr(modulo, k) for k in ("copia", "correr")}
        modulo.copia, modulo.correr = copia, correr
        try:
            with self.assertRaises(KeyboardInterrupt):
                modulo.mutar(["x"], 1)
        finally:
            for k, v in antes.items():
                setattr(modulo, k, v)
        self.assertEqual(os.listdir(dir_), [], "queda la copia sin mutar")

    def test_mae_org(self):
        self.probar(base)

    def test_demonio(self):
        import mutar_demonio
        self.probar(mutar_demonio)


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
