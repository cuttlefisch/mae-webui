#!/usr/bin/env python3
"""Comprueba que el texto de estado no se queda atrás del código.

Cada documento de estado lleva una línea `#+ESTADO: AAAA-MM-DD — texto`. La fecha se compara con
la del último commit de HEAD (`git log -1 --format=%cI`), nunca con el reloj: para un mismo commit
el resultado es siempre el mismo. Falla si falta la línea, si la fecha no se entiende, si es
posterior al commit o si es más de MAX_ATRASO_DIAS anterior.
"""
import re
import subprocess
import sys
from datetime import date, datetime

# Siete días: una semana de trabajo sin tocar el estado ya es leerlo con retraso, y quien lo lee
# se fía de él.
MAX_ATRASO_DIAS = 7

DOCUMENTOS = ("README.org",)
LINEA = re.compile(r"^#\+ESTADO:[ \t]*(\S+)", re.MULTILINE)


def comprobar(nombre, texto, fecha_commit):
    """Devuelve un mensaje de error, o None si el estado está al día."""
    m = LINEA.search(texto)
    if not m:
        return f"{nombre}: falta la línea '#+ESTADO: AAAA-MM-DD — …'"
    try:
        fecha = date.fromisoformat(m.group(1))
    except ValueError:
        return f"{nombre}: la fecha del estado no se entiende: {m.group(1)!r}"
    if fecha > fecha_commit:
        return f"{nombre}: el estado es del {fecha}, posterior al último commit ({fecha_commit})"
    if (fecha_commit - fecha).days > MAX_ATRASO_DIAS:
        return (
            f"{nombre}: el estado es del {fecha}, más de {MAX_ATRASO_DIAS} días anterior "
            f"al último commit ({fecha_commit})"
        )
    return None


def fecha_ultimo_commit():
    salida = subprocess.run(
        ["git", "log", "-1", "--format=%cI"], check=True, capture_output=True, text=True
    ).stdout.strip()
    return datetime.fromisoformat(salida).date()


def main():
    fecha_commit = fecha_ultimo_commit()
    errores = []
    for nombre in DOCUMENTOS:
        try:
            with open(nombre, encoding="utf8") as f:
                texto = f.read()
        except OSError as e:
            errores.append(f"{nombre}: no se puede leer ({e})")
            continue
        error = comprobar(nombre, texto, fecha_commit)
        if error:
            errores.append(error)
    if errores:
        print("\n".join(errores), file=sys.stderr)
        return 1
    print(f"OK: el estado de {', '.join(DOCUMENTOS)} está al día (commit del {fecha_commit})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
