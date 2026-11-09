# SPDX-License-Identifier: GPL-3.0-or-later
"""Pruebas de lo que hace barato al corredor de mutantes sin que pruebe menos (pruebas/mutar_mae_org.py,
que también usa pruebas/mutar_demonio.py): la foto de la copia de trabajo, la línea base de pruebas
que pasan, los ficheros de prueba que mataron a un mutante y la elección con --desde; y de lo que lo
hace correr varios a la vez sin mentir: los hilos de cada suite, los canarios, la siembra de cada
llamada y cómo se para (un fallo o un Ctrl-C).

Cada prueba está pensada para caer si se quita el mecanismo que nombra; se comprueba rompiéndolo.
Solo biblioteca estándar.
"""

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
        mutar_demonio.quitar_demonios = lambda d: []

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
        self.assertEqual(base.con_canarios(["a", "b", "c", "d"], 3),
                         [(None, 1), ("a", None), ("b", None), (None, 2), ("c", None),
                          ("d", None), (None, 3)])
        self.assertEqual(base.con_canarios(["a", "b"], 2),
                         [(None, 1), ("a", None), ("b", None), (None, 2)])
        self.assertEqual(base.con_canarios(["a", "b"], 1), [(None, 1), ("a", None), ("b", None)])
        self.assertEqual(base.con_canarios(["a"], 0), [("a", None)])
        self.assertEqual([base.canarios_para(t, n) for t, n in ((8, 300), (2, 300), (8, 1), (1, 5))],
                         [3, 2, 1, 1])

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

        malos, canarios_mal = base.ejecutar_mutantes(list(self.M), self.M, self.registro, self.copia,
                                                     correr, 3, canarios=3)
        self.assertEqual(malos, [])
        self.assertEqual(len(canarios_mal), 1)
        self.assertIn("canario 2 de 3", canarios_mal[0])
        # Cada canario corre todo: ni el fichero mutado ni asesinos (ningún atajo).
        canarios = [(f, a) for n, f, a in llamadas if n.startswith("canario")]
        self.assertEqual(canarios, [(None, [])] * 3)
        # Los MUERTO de una pasada no fiable no quedan en el registro (--desde los correrá).
        self.assertEqual(base.leer_json(self.registro) or {}, {})
        linea = base.final(malos, 6, 6, "pasada entera", canarios_mal, 3)
        self.assertTrue(linea.startswith("NO FIABLE: 1 de 3"), linea)
        self.assertTrue(linea.endswith("vivos o con error: [] (6 de 6 mutantes; pasada entera)"))

    def test_con_los_canarios_bien_el_registro_queda(self):
        malos, canarios_mal = base.ejecutar_mutantes(
            list(self.M), self.M, self.registro, self.copia,
            lambda d, n, f, a: ([], []) if f is None else self.matar(d), 3, canarios=3)
        self.assertEqual((malos, canarios_mal), ([], []))
        self.assertEqual(sorted(base.leer_json(self.registro)), sorted(self.M))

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
        import contextlib
        import io
        import time
        llamadas = []

        def correr(d, nombre, fichero, asesinos):
            llamadas.append(nombre)
            raise RuntimeError("roto")

        class Salida(io.StringIO):
            # El hilo principal dice que para y después pone _PARANDO y cancela la cola: aquí espera
            # antes, para que el hilo que quedó libre coja el siguiente sin que el principal lo haya
            # parado. Solo lo para que el hilo que falló pusiera _PARANDO antes de acabar.
            def write(self, t):
                if t.startswith("parando"):
                    time.sleep(0.3)
                return super().write(t)

        with contextlib.redirect_stdout(Salida()), self.assertRaisesRegex(RuntimeError, "roto"):
            base.ejecutar_mutantes(list(self.M), self.M, self.registro, self.copia, correr, 1,
                                   canarios=1)
        self.assertEqual(llamadas, ["canario 1 de 1"])
        self.assertEqual(os.listdir(self.dir), [], "quedan copias")
        self.assertFalse(base._PARANDO.is_set())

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

    def parar_con(self, preparar):
        """Un mutante corre `sh -c "PREPARAR; touch LISTO; exec sleep 30"` (con base.ejecutar de
        verdad); otro lanza KeyboardInterrupt (como un Ctrl-C) en cuanto el primero está listo (si no,
        la señal llegaría antes que su `trap`). Devuelve (segundos hasta salir, el grupo, si el hilo
        del primero había terminado al salir)."""
        import time
        terminado = []
        marca = tempfile.mkdtemp(prefix="listo-")  # fuera de self.dir, que tiene que quedar vacío
        self.addCleanup(subprocess.run, ["rm", "-rf", marca], check=True)
        listo = os.path.join(marca, "listo")
        orden = ["sh", "-c", f'{preparar} touch "{listo}"; exec sleep 30']

        def correr(d, nombre, fichero, asesinos):
            if nombre == "m0":
                try:
                    base.ejecutar(orden, d, None, 60)
                finally:
                    time.sleep(0.3)  # lo que tarde en recoger: ejecutar_mutantes tiene que esperarlo
                    terminado.append(True)
                return [], []
            grupo.append(self.esperar_grupo())
            limite = time.monotonic() + 10
            while not os.path.exists(listo) and time.monotonic() < limite:
                time.sleep(0.01)
            raise KeyboardInterrupt()

        grupo = []
        inicio = time.monotonic()
        with self.assertRaises(KeyboardInterrupt):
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
        import signal
        import threading
        import time
        grupo = []

        def interrumpir():
            grupo.append(self.esperar_grupo())
            signal.pthread_kill(threading.main_thread().ident, signal.SIGINT)

        threading.Thread(target=interrumpir).start()
        inicio = time.monotonic()
        with self.assertRaises(KeyboardInterrupt):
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
