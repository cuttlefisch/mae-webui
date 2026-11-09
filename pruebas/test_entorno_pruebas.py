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
import os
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
    los tres servicios arrancan, dice qué abrir con sus puertos, y al parar (Ctrl-C, o uno que se
    cae) no queda ninguno escuchando ni corriendo."""

    def setUp(self):
        self.assertEqual(restos(), VACIO, "quedan restos de antes: no se puede saber qué deja esta")
        self.vite, self.puente = puerto_local_libre(), puerto_local_libre()
        self.lector = tempfile.mkdtemp(prefix="lector-", dir=os.path.join(RAIZ, ".cache"))
        self.addCleanup(shutil.rmtree, self.lector, ignore_errors=True)
        entorno = dict(os.environ, MAE_WEB_PUERTO=str(self.vite),
                       MAE_WEB_PUERTO_PUENTE=str(self.puente), MAE_WEB_DIR_LECTOR=self.lector)
        self.p = subprocess.Popen([SCRIPT, "pruebas", SCRIPT, "servicios"], env=entorno,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                  start_new_session=True)
        self.salida = []
        # Lo que escribe, en un hilo que pasa cada línea a una cola: así se espera con plazo (un
        # readline sin plazo se quedaría esperando para siempre si el proceso calla, y select no ve
        # lo que Python ya leyó a su búfer). Se lee hasta la última línea del aviso de «listo».
        import queue
        import threading
        self.cola = queue.Queue()
        self.lector_hilo = threading.Thread(
            target=lambda: [self.cola.put(linea) for linea in self.p.stdout] and self.cola.put(None),
            daemon=True)
        self.lector_hilo.start()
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
            self.salida.append(linea.rstrip("\n"))

    def procesos(self):
        """Lo que sigue corriendo en la sesión de la ejecución (sus pids)."""
        r = subprocess.run(["ps", "-o", "pid=", "-s", str(self.p.pid)], capture_output=True,
                           text=True)
        return [int(x) for x in r.stdout.split()]

    def esperar_fin(self, codigo):
        self.assertEqual(self.p.wait(timeout=120), codigo)
        self.lector_hilo.join(timeout=10)
        self.p.stdout.close()
        self.assertFalse(escucha(self.vite), "Vite sigue escuchando")
        self.assertFalse(escucha(self.puente), "el puente sigue escuchando")
        self.assertEqual(self.procesos(), [], "quedan procesos de la ejecución")
        self.assertEqual(restos(), VACIO)

    def test_listos_dice_que_abrir_y_ctrl_c_lo_para_todo(self):
        import urllib.request
        texto = "\n".join(self.salida)
        self.assertIn(f"http://127.0.0.1:{self.vite}/src/editor/indice.html?kb=demo&puente="
                      f"{self.puente}&editor=editor-a", texto)
        self.assertIn("&editor=editor-b", texto)
        self.assertTrue(escucha(self.puente))
        with urllib.request.urlopen(f"http://127.0.0.1:{self.vite}/src/editor/indice.html") as r:
            self.assertEqual(r.status, 200)
        self.assertTrue(os.path.isfile(os.path.join(self.lector, "estado.json")))
        self.assertTrue(os.listdir(os.path.join(self.lector, "paginas")))
        os.killpg(self.p.pid, signal.SIGINT)
        self.esperar_fin(130)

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
