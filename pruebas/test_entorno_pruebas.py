# SPDX-License-Identifier: GPL-3.0-or-later
"""Pruebas de `scripts/entorno.sh pruebas`, el demonio de usar y tirar de las pruebas.

Las pruebas del entorno corren dentro de él, así que no verían si deja de limpiar, si elige un
puerto que Docker sin privilegios no reenvía o si no quita lo que dejó una ejecución matada: esto
lo mira desde fuera. Cada prueba está pensada para caer si se quita el mecanismo que nombra; se
comprueba rompiéndolo.

Necesitan Docker y la imagen del demonio (scripts/entorno.sh construir): solo con
MAE_WEB_ENTORNO=1 (en la integración continua, que no tiene Docker, se saltan).
    MAE_WEB_ENTORNO=1 python3 -m unittest pruebas/test_entorno_pruebas.py -v
"""

import hashlib
import json
import os
import pathlib
import re
import shutil
import signal
import subprocess
import tempfile
import time
import unittest

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join(RAIZ, "scripts", "entorno.sh")
PROYECTO = "mae-web-" + hashlib.sha256(RAIZ.encode()).hexdigest()[:8] + "-pruebas-"
DIRS = os.path.join(RAIZ, ".cache", "pruebas-demonio")
# Lo que Servicios retrasa el arranque del almacén de lectura (ver su setUp).
RETRASO_LECTOR_MS = 6000


def restos():
    """Contenedores, volúmenes y redes de demonios de pruebas de esta copia, y sus directorios."""
    def nombres(orden, formato):
        r = subprocess.run(["docker", *orden, "--format", formato], capture_output=True, text=True,
                           check=True)
        return [n for n in r.stdout.split() if n.startswith(PROYECTO)]
    dirs = sorted(os.listdir(DIRS)) if os.path.isdir(DIRS) else []
    return {"contenedores": nombres(["ps", "-a"], "{{.Names}}"),
            "volumenes": nombres(["volume", "ls"], "{{.Name}}"),
            "redes": nombres(["network", "ls"], "{{.Name}}"), "dirs": dirs}


VACIO = {"contenedores": [], "volumenes": [], "redes": [], "dirs": []}


def en_marcha(*orden):
    """Lanza `pruebas ORDEN` en su propio grupo de procesos y espera a que su demonio esté."""
    antes = set(restos()["contenedores"])
    p = subprocess.Popen([SCRIPT, "pruebas", *orden], stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True)
    fin = time.monotonic() + 120
    while True:
        nuevos = set(restos()["contenedores"]) - antes
        if nuevos:
            # Y que ya corre ORDEN (sembrado y todo): su hijo es ORDEN.
            hijos = subprocess.run(["ps", "--ppid", str(p.pid), "-o", "comm="],
                                   capture_output=True, text=True).stdout.split()
            if orden[0] in hijos:
                return p, nuevos.pop()
        if time.monotonic() > fin or p.poll() is not None:
            p.kill()
            raise AssertionError("el demonio de las pruebas no arrancó")
        time.sleep(0.3)


def pruebas(*orden, **kw):
    return subprocess.run([SCRIPT, "pruebas", *orden], capture_output=True, text=True, timeout=180,
                          **kw)


@unittest.skipUnless(os.environ.get("MAE_WEB_ENTORNO") == "1", "necesita Docker y la imagen")
class EntornoPruebas(unittest.TestCase):
    def setUp(self):
        self.assertEqual(restos(), VACIO, "quedan restos de antes: no se puede saber qué deja esta")

    def test_el_codigo_de_salida_es_el_de_la_orden_y_no_queda_nada(self):
        r = pruebas("sh", "-c", "exit 7")
        self.assertEqual(r.returncode, 7, r.stderr[-2000:])
        self.assertEqual(restos(), VACIO)

    def test_el_demonio_acepta_en_su_puerto_fuera_del_rango_efimero_y_esta_sembrado(self):
        # El puerto que reciben las pruebas tiene que aceptar conexiones (con Docker sin privilegios,
        # uno del rango efímero sale en `docker port` pero no se reenvía) y la KB demo, estar.
        r = pruebas("node", "-e", """
            const net = require("node:net");
            const p = Number(process.env.MAE_WEB_PUERTO_DEMONIO);
            const s = net.connect(p, "127.0.0.1", () => { console.log("PUERTO " + p); s.end(); });
            s.on("error", (e) => { console.error(e.code); process.exit(3); });
        """)
        self.assertEqual(r.returncode, 0, r.stderr[-2000:])
        self.assertIn("KB demo sembrada: 12 nodos", r.stdout)
        puerto = int(r.stdout.split("PUERTO ")[1].split()[0])
        self.assertTrue(9500 <= puerto <= 9999, puerto)
        self.assertEqual(restos(), VACIO)

    def test_el_escucha_websocket_en_otro_puerto_fuera_del_rango_efimero_y_contesta(self):
        # El escucha de /ws (MAE 0.14.151) tiene su propio puerto, distinto del de colaboración y
        # también fuera del rango efímero, y contesta con el certificado del entorno fijado.
        r = pruebas("sh", "-c", 'node desarrollo/ws.ts esperar && '
                    'echo "PUERTOS $MAE_WEB_PUERTO_DEMONIO $MAE_WEB_PUERTO_WS"', cwd=RAIZ)
        self.assertEqual(r.returncode, 0, r.stderr[-2000:])
        demonio, ws = (int(x) for x in r.stdout.split("PUERTOS ")[1].split()[:2])
        self.assertNotEqual(demonio, ws)
        self.assertTrue(9500 <= ws <= 9999, ws)
        self.assertEqual(restos(), VACIO)

    def test_otra_ejecucion_a_la_vez_no_quita_un_demonio_vivo_y_term_limpia(self):
        a, contenedor = en_marcha("sleep", "300")
        try:
            r = pruebas("true")
            self.assertEqual(r.returncode, 0, r.stderr[-2000:])
            self.assertIn(contenedor, restos()["contenedores"])
        finally:
            os.killpg(a.pid, signal.SIGTERM)
            codigo = a.wait(timeout=120)
        self.assertEqual(codigo, 143)
        self.assertEqual(restos(), VACIO)

    def test_ctrl_c_limpia_y_sale_con_130(self):
        a, _ = en_marcha("sleep", "300")
        os.killpg(a.pid, signal.SIGINT)
        self.assertEqual(a.wait(timeout=120), 130)
        self.assertEqual(restos(), VACIO)

    def test_un_directorio_sin_pid_de_hace_rato_se_quita_y_un_enlace_nunca_se_sigue(self):
        os.makedirs(DIRS, exist_ok=True)
        # Una ejecución cortada al crear su directorio, hace dos minutos: sin pid.
        cortado = os.path.join(DIRS, "0badc0de")
        os.makedirs(os.path.join(cortado, "publico"))
        viejo = time.time() - 120
        os.utime(cortado, (viejo, viejo))
        # Uno recién creado sin pid (otra ejecución que empieza ahora mismo): no se toca.
        reciente = os.path.join(DIRS, "c0ffee00")
        os.makedirs(reciente)
        enlace = os.path.join(DIRS, "deadbeef")
        # Un enlace con nombre de identificador a un directorio de fuera con un pid muerto: rm -rf
        # "enlace/" borraría lo de dentro del destino.
        fuera = tempfile.mkdtemp(dir=os.path.join(RAIZ, ".cache"))
        try:
            with open(os.path.join(fuera, "pid"), "w") as f:
                f.write("999999999\n")
            with open(os.path.join(fuera, "testigo"), "w") as f:
                f.write("no se toca\n")
            os.symlink(fuera, enlace)
            r = pruebas("true")
            self.assertEqual(r.returncode, 0, r.stderr[-2000:])
            self.assertFalse(os.path.exists(cortado))
            self.assertTrue(os.path.isdir(reciente))
            self.assertTrue(os.path.exists(os.path.join(fuera, "testigo")))
            self.assertTrue(os.path.exists(os.path.join(fuera, "pid")))
        finally:
            # También si algo falla: un enlace o un directorio que se queden harían caer el setUp de
            # todas las pruebas de después.
            if os.path.islink(enlace):
                os.unlink(enlace)
            shutil.rmtree(fuera)
            shutil.rmtree(reciente, ignore_errors=True)
        self.assertEqual(restos(), VACIO)

    def test_si_docker_no_puede_quitar_el_demonio_su_directorio_queda_para_la_siguiente(self):
        # Un docker que falla al quitar (down) y pasa lo demás al de verdad.
        falso = tempfile.mkdtemp(dir=os.path.join(RAIZ, ".cache"))
        try:
            real = shutil.which("docker")
            with open(os.path.join(falso, "docker"), "w") as f:
                f.write(f'#!/bin/sh\ncase " $* " in *" down "*) exit 1 ;; esac\nexec "{real}" "$@"\n')
            os.chmod(os.path.join(falso, "docker"), 0o755)
            entorno = dict(os.environ, PATH=falso + os.pathsep + os.environ["PATH"])
            r = pruebas("true", env=entorno)
            self.assertEqual(r.returncode, 0, r.stderr[-2000:])
            quedan = restos()
            self.assertNotEqual(quedan["contenedores"], [])
            self.assertEqual(len(quedan["dirs"]), 1)
            self.assertTrue(os.path.isfile(os.path.join(DIRS, quedan["dirs"][0], "pid")))
        finally:
            shutil.rmtree(falso)
        # Con Docker bien, la siguiente lo quita.
        r = pruebas("true")
        self.assertEqual(r.returncode, 0, r.stderr[-2000:])
        self.assertEqual(restos(), VACIO)

    def test_lo_que_deja_una_ejecucion_matada_lo_quita_la_siguiente(self):
        p = subprocess.Popen([SCRIPT, "pruebas", "sleep", "300"], stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True)
        try:
            fin = time.monotonic() + 120
            while not restos()["contenedores"]:
                self.assertLess(time.monotonic(), fin, "el demonio de las pruebas no arrancó")
                time.sleep(0.5)
            time.sleep(1)
        finally:
            # SIGKILL: el envoltorio no puede limpiar.
            os.killpg(p.pid, signal.SIGKILL)
            p.wait()
        self.assertNotEqual(restos()["contenedores"], [])
        r = pruebas("true")
        self.assertEqual(r.returncode, 0, r.stderr[-2000:])
        self.assertEqual(restos(), VACIO)



def puerto_local_libre():
    import socket
    with socket.socket() as so:
        so.bind(("127.0.0.1", 0))
        return so.getsockname()[1]


def escucha(puerto):
    import socket
    try:
        with socket.create_connection(("127.0.0.1", puerto), timeout=2):
            return True
    except OSError:
        return False


@unittest.skipUnless(os.environ.get("MAE_WEB_ENTORNO") == "1", "necesita Docker y la imagen")
class Servicios(unittest.TestCase):
    """`entorno.sh servicios` (lo que `demo` lanza tras arrancar), contra un demonio de usar y tirar:
    los tres servicios arrancan, dice qué abrir con sus puertos, y al parar (Ctrl-C, un TERM solo a
    servicios, o uno que se cae) no queda ninguno escuchando ni corriendo."""

    def setUp(self):
        self.assertEqual(restos(), VACIO, "quedan restos de antes: no se puede saber qué deja esta")
        self.vite, self.puente = puerto_local_libre(), puerto_local_libre()
        self.lector = tempfile.mkdtemp(prefix="lector-", dir=os.path.join(RAIZ, ".cache"))
        self.addCleanup(shutil.rmtree, self.lector, ignore_errors=True)
        # El estado de una ejecución anterior: «listo» no puede salir de él (se quita al empezar).
        self.inicio = time.time()
        with open(os.path.join(self.lector, "estado.json"), "w", encoding="utf-8") as fh:
            json.dump({"ultimaPasada": "2000-01-01T00:00:00.000Z", "nodos": 0}, fh)
        # Con la KB de prueba, el almacén acaba su primera pasada antes de que Vite escuche, y un
        # estado viejo no adelantaría nada. Con una KB grande la pasada tarda (unos 48 s con 1000
        # nodos): aquí se retrasa el arranque del almacén, y solo el suyo, para que lo de antes se vea.
        retraso = tempfile.mkdtemp(prefix="retraso-", dir=os.path.join(RAIZ, ".cache"))
        self.addCleanup(shutil.rmtree, retraso, ignore_errors=True)
        precarga = os.path.join(retraso, "retraso.mjs")
        # Al aplicarse, deja la hora en una marca: la prueba comprueba que el retraso se aplicó.
        self.marca = os.path.join(retraso, "marca")
        with open(precarga, "w", encoding="utf-8") as fh:
            fh.write('import { writeFileSync } from "node:fs";\n'
                     'if (process.argv[1]?.endsWith("/desarrollo/lector.ts")) {\n'
                     f'  writeFileSync({json.dumps(self.marca)}, String(Date.now()));\n'
                     '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0,'
                     f' {RETRASO_LECTOR_MS});\n'
                     '}\n')
        opciones = f"{os.environ.get('NODE_OPTIONS', '')} --import {pathlib.Path(precarga).as_uri()}"
        entorno = dict(os.environ, MAE_WEB_PUERTO=str(self.vite),
                       MAE_WEB_PUERTO_PUENTE=str(self.puente), MAE_WEB_DIR_LECTOR=self.lector,
                       NODE_OPTIONS=opciones.strip(),
                       # Una sola pasada: estado.json es entonces el de la pasada que dio «listo», no
                       # el de una posterior (cada pasada lo reescribe).
                       MAE_WEB_SONDEO_MS="3600000")
        self.p = subprocess.Popen([SCRIPT, "pruebas", SCRIPT, "servicios"], env=entorno,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                  start_new_session=True)
        # Pase lo que pase en la prueba, la ejecución se para (Ctrl-C, y si no basta, KILL) y su
        # demonio se quita: una prueba que falla no deja nada que haga fallar a la siguiente.
        self.addCleanup(self.parar)
        self.salida = []
        # Lo que escribe, en un hilo que pasa cada línea a una cola: así se espera con plazo (un
        # readline sin plazo se quedaría esperando para siempre si el proceso calla, y select no ve
        # lo que Python ya leyó a su búfer). Se lee hasta la última línea del aviso de «listo».
        import queue
        import threading
        self.cola = queue.Queue()
        def leer():
            try:
                for linea in self.p.stdout:
                    self.cola.put(linea)
            finally:
                self.cola.put(None)  # el final, también si no escribió nada

        self.lector_hilo = threading.Thread(target=leer, daemon=True)
        self.lector_hilo.start()
        self.listo_en = None
        fin = time.monotonic() + 240
        while not (self.salida and self.salida[-1].startswith("Ctrl-C para todo")):
            try:
                linea = self.cola.get(timeout=max(fin - time.monotonic(), 0.01))
            except queue.Empty:
                os.killpg(self.p.pid, signal.SIGINT)
                self.p.wait(timeout=120)
                raise AssertionError(f"servicios no estuvo listo: {self.salida[-15:]}")
            if linea is None:
                raise AssertionError(f"servicios terminó antes de estar listo: {self.salida[-15:]}")
            if linea.startswith("Listo."):
                self.listo_en = time.time()
            self.salida.append(linea.rstrip("\n"))
        self.assertIsNotNone(self.listo_en, f"no dijo «Listo.»: {self.salida[-15:]}")

    def parar(self):
        if self.p.poll() is None:
            try:
                os.killpg(self.p.pid, signal.SIGINT)
                self.p.wait(timeout=60)
            except (ProcessLookupError, subprocess.TimeoutExpired):
                try:
                    os.killpg(self.p.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                self.p.wait(timeout=30)
        # Lo que la ejecución dejara vivo ya lo juzgó la prueba (esperar_fin); aquí solo se quita. Sin
        # esto, uno que sobrevive (Vite atiende el SIGINT y no termina) tiene abierta la tubería: el
        # hilo no ve nunca el final, y cerrarla mientras lee se queda esperando su cerrojo.
        # Si ps falla, se sigue limpiando (si no, el demonio quedaría y la siguiente prueba fallaría
        # por restos), y el error se da al final.
        error = None
        try:
            vivos = self.procesos()
        except AssertionError as e:
            error, vivos = e, []
        for pid in vivos:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        self.lector_hilo.join(timeout=10)
        if not self.lector_hilo.is_alive():
            self.p.stdout.close()
        if restos() != VACIO:  # un KILL no deja limpiar al envoltorio: lo quita la siguiente
            subprocess.run([SCRIPT, "pruebas", "true"], capture_output=True, timeout=180)
        if error is not None:
            raise error

    def procesos(self):
        """Lo que sigue corriendo en la sesión de la ejecución (sus pids)."""
        r = subprocess.run(["ps", "-o", "pid=", "-s", str(self.p.pid)], capture_output=True,
                           text=True)
        # ps sale con 1 si no hay ninguno; otra cosa es un error, no «no queda nada».
        self.assertIn(r.returncode, (0, 1), r.stderr)
        return [int(x) for x in r.stdout.split()]

    def esperar_fin(self, codigo):
        self.assertEqual(self.p.wait(timeout=120), codigo)
        self.assertFalse(escucha(self.vite), "Vite sigue escuchando")
        self.assertFalse(escucha(self.puente), "el puente sigue escuchando")
        self.assertEqual(self.procesos(), [], "quedan procesos de la ejecución")
        # Uno que se fue de la sesión (setsid, doble fork) no sale en ps -s, pero tendría la salida
        # abierta: el hilo que la lee no vería el final.
        self.lector_hilo.join(timeout=10)
        self.assertFalse(self.lector_hilo.is_alive(),
                         "alguien fuera de la sesión tiene la salida abierta")
        self.assertEqual(restos(), VACIO)

    def test_listos_dice_que_abrir_y_ctrl_c_lo_para_todo(self):
        import urllib.request
        texto = "\n".join(self.salida)
        # Por C (el mismo Vite), y cómo ir por el puente.
        self.assertIn(f"http://127.0.0.1:{self.vite}/src/editor/indice.html?kb=demo&editor=editor-a",
                      texto)
        self.assertIn(f"&transporte=puente&puente={self.puente}", texto)
        self.assertIn("&editor=editor-b", texto)
        self.assertTrue(escucha(self.puente))
        with urllib.request.urlopen(f"http://127.0.0.1:{self.vite}/src/editor/indice.html") as r:
            self.assertEqual(r.status, 200)
        # El Vite de servicios da los tokens de C (desarrollo/pasarela-c.ts, con el contenedor del
        # demonio): uno, a una página suya. El token no se escribe en ningún sitio.
        origen = f"http://127.0.0.1:{self.vite}"
        pet = urllib.request.Request(f"{origen}/__desarrollo/token?editor=editor-a", data=b"",
                                     method="POST", headers={"Origin": origen})
        with urllib.request.urlopen(pet) as r:
            self.assertEqual(r.status, 200)
            # assertTrue y no assertRegex: si falla, no enseña lo que llegó.
            jwt = re.fullmatch(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", r.read().decode())
            self.assertTrue(jwt is not None, "no es un JWT (el valor no se enseña)")
        # «Listo» salió de una pasada de esta ejecución, no del estado que había.
        with open(os.path.join(self.lector, "estado.json"), encoding="utf-8") as fh:
            ultima = json.load(fh)["ultimaPasada"]
        # Con una sola pasada, es la que dio «listo»: de esta ejecución, y acabada ANTES de decirlo.
        from datetime import datetime
        acabo = datetime.fromisoformat(ultima.replace("Z", "+00:00")).timestamp()
        self.assertGreater(acabo, self.inicio - 1, ultima)
        self.assertLessEqual(acabo, self.listo_en, ultima)
        # El retraso del almacén se aplicó: la pasada acabó al menos ese tiempo después de que la
        # precarga empezara a esperar (si no, esta prueba no distingue un estado viejo).
        with open(self.marca, encoding="utf-8") as fh:
            espero_desde = int(fh.read()) / 1000
        self.assertGreaterEqual(acabo - espero_desde, RETRASO_LECTOR_MS / 1000, ultima)
        self.assertTrue(os.listdir(os.path.join(self.lector, "paginas")))
        # (El 130 es el del envoltorio, `pruebas`; lo que prueba que servicios paró a los suyos es que
        # no queda nada, abajo.)
        os.killpg(self.p.pid, signal.SIGINT)
        self.esperar_fin(130)

    def test_un_term_solo_a_servicios_lo_para_todo(self):
        # Sin Ctrl-C en el grupo: aquí sus hijos no reciben nada, solo los para su trampa.
        # servicios es hijo directo del envoltorio (cuya línea de órdenes también lo nombra).
        r = subprocess.run(["pgrep", "-P", str(self.p.pid), "-f", "entorno.sh servicios$"],
                           capture_output=True, text=True)
        pids = [int(x) for x in r.stdout.split()]
        self.assertEqual(len(pids), 1, r.stdout)
        os.kill(pids[0], signal.SIGTERM)
        self.esperar_fin(143)

    def test_si_uno_se_cae_se_paran_los_demas(self):
        r = subprocess.run(["pgrep", "-s", str(self.p.pid), "-f", "desarrollo/lector.ts"],
                           capture_output=True, text=True)
        pids = [int(x) for x in r.stdout.split()]
        self.assertTrue(pids, "no encuentro el almacén de lectura")
        for pid in pids:
            os.kill(pid, signal.SIGKILL)
        self.esperar_fin(1)


if __name__ == "__main__":
    unittest.main()
