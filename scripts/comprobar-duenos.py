#!/usr/bin/env python3
"""Comprueba que la dueña de cada KB es la identidad del demonio, y que ninguna persona lo es.

Una KB en la que edita gente tiene por dueña al demonio: así ninguna persona puede saltarse la revisión
(fijar la política, aprobar por su cuenta) con el papel de dueña. Esta comprobación se pasa al abrir la KB
a la escritura y después de dar de alta a cada editora.

Uso:
    comprobar-duenos.py --esperado SHA256:… --kb <id> [--kb <id> …] -- <orden de mae-daemon …>

`--esperado` es la huella del demonio, apuntada de antemano (`mae-daemon identity`, «fingerprint»).
No se pide aquí: esa orden genera una identidad si no la encuentra, y una comprobación no escribe nada.
Lo que va tras `--` es cómo se llama a mae-daemon en ese anfitrión. Se le añade
`kb member list --kb-id <id>` por cada KB.

Lee la salida de `kb member list` de MAE (member_cli.rs, `listing`, 0.14.330): primero «owner  <huella>»,
y después una fila «<papel> <huella>» por cada otro miembro. Una fila «owner» que no es la primera es una
segunda dueña, y se dice.

Sale con 0 si todas las KB pasan, 1 si alguna falla y 2 si el uso es incorrecto. Imprime una línea
PASA o FALLA por KB. Las huellas son públicas: no hay nada secreto en lo que imprime.
"""
import re
import subprocess
import sys

HUELLA = re.compile(r"^SHA256:[A-Za-z0-9+/]{43}$")
FILA = re.compile(r"^(\S+)[ \t]+(\S+)$")
# Los papeles que MAE imprime (shared/sync, Role: owner, editor y viewer). Otro es una lista que no se ha
# leído, y no se da por buena.
PAPELES = ("owner", "editor", "viewer")
# Lo más que se espera a `kb member list` (un demonio colgado no cuelga la comprobación): la orden lee
# una lista pequeña por su zócalo; dos minutos es mucho más de lo que tarda, y la comprobación sigue.
TIEMPO_MAX_S = 120


def revisar(texto, esperado):
    """Lo que está mal en la lista de miembros de una KB (una lista vacía si nada)."""
    lineas = [l for l in texto.splitlines() if l.strip()]
    if not lineas:
        return ["la lista de miembros está vacía: sin la fila de la dueña"]
    problemas = []
    filas = []
    for l in lineas:
        m = FILA.match(l.strip())
        if not m:
            problemas.append(f"una línea que no es «<papel> <huella>»: {l!r}")
            continue
        if m.group(1) not in PAPELES:
            problemas.append(f"un papel que MAE no imprime ({', '.join(PAPELES)}): {l!r}")
            continue
        filas.append((m.group(1), m.group(2)))
    if problemas:
        return problemas
    papel, duena = filas[0]
    if papel != "owner":
        return [f"la primera fila no es la dueña: {papel} {duena}"]
    if duena != esperado:
        problemas.append(f"la dueña es {duena}, no el demonio ({esperado})")
    for papel, huella in filas[1:]:
        if papel == "owner":
            problemas.append(f"otra dueña: {huella}")
    return problemas


def main(argv):
    try:
        corte = argv.index("--")
    except ValueError:
        print(__doc__.strip().splitlines()[0], file=sys.stderr)
        print("falta «--» y la orden de mae-daemon", file=sys.stderr)
        return 2
    opciones, orden = argv[:corte], argv[corte + 1 :]
    esperado, kbs = None, []
    i = 0
    while i < len(opciones):
        if opciones[i] in ("--esperado", "--kb") and i + 1 < len(opciones):
            if opciones[i] == "--esperado":
                esperado = opciones[i + 1]
            else:
                kbs.append(opciones[i + 1])
            i += 2
        else:
            print(f"opción desconocida o sin valor: {opciones[i]}", file=sys.stderr)
            return 2
    if esperado is None or not HUELLA.match(esperado):
        print("--esperado: hace falta la huella del demonio (SHA256: y 43 caracteres)", file=sys.stderr)
        return 2
    if not kbs or not orden:
        print("hace falta al menos una --kb y la orden de mae-daemon tras «--»", file=sys.stderr)
        return 2
    fallos = 0
    for kb in kbs:
        try:
            r = subprocess.run(
                [*orden, "kb", "member", "list", "--kb-id", kb],
                capture_output=True,
                encoding="utf-8",
                errors="replace",
                check=False,
                timeout=TIEMPO_MAX_S,
            )
        except (OSError, subprocess.TimeoutExpired) as e:
            # Sin ejecutar, o sin acabar: es una FALLA de esta KB, y se sigue con las demás.
            fallos += 1
            print(f"FALLA {kb}: `kb member list` no se pudo leer: {e}")
            continue
        if r.returncode != 0:
            problemas = [f"`kb member list` salió con {r.returncode}: {r.stderr.strip()[:300]}"]
        else:
            problemas = revisar(r.stdout, esperado)
        if problemas:
            fallos += 1
            for p in problemas:
                print(f"FALLA {kb}: {p}")
        else:
            print(f"PASA  {kb}: la dueña es el demonio y sólo él")
    return 1 if fallos else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
