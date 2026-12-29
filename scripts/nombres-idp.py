#!/usr/bin/env python3
"""Los nombres de las personas del proveedor de identidad (authentik), para el lector del registro.

Para el registro de la revisión (scripts/registro-revision.py, --nombres): la cadena firmada de MAE nombra
a cada persona por su sujeto (el «sub» del token), no por su nombre. Este script lee del proveedor el
sujeto y el nombre de cada usuario y los escribe como «sujeto<TAB>nombre», uno por línea. Quien exporta
sella este fichero junto a la exportación. No se escribe a mano.

Uso:
    nombres-idp.py --url https://idp.ejemplo --salida nombres.tsv [--ruta <path>] [--ca <ca.pem>] < token

- El token de la API (de solo lectura de usuarios) llega por la entrada estándar, nunca en los
  argumentos ni en el entorno, y no se escribe en ninguna parte. Conviene que sea de la persona que
  exporta y de vida corta: creado en el proveedor justo antes y borrado justo después.
- Solo lee: GET /api/v3/core/users/ (página a página). El sujeto es el «uid» del usuario: el «sub» del
  token con el modo de sujeto de authentik «hashed_user_id» (desarrollo/authentik/mae-web.yaml). Con
  otro modo, el sujeto sería otro: entonces este script no vale tal cual.
- `--ruta`: solo los usuarios de esa ruta de authentik (en las pruebas, mae-web-pruebas).
- HTTPS con el certificado comprobado (`--ca` para una CA propia). HTTP solo hacia localhost o
  127.0.0.1 (el proveedor de pruebas).
- Escribe un fichero, el de `--salida`, que no existía (0600). Un sujeto dos veces, o un usuario sin
  nombre ni usuario: error, y no escribe nada.

Sale con 0 si escribió el fichero, 1 si algo falló (lo dice, sin el token), 2 si el uso es incorrecto.
"""
import argparse
import json
import os
import ssl
import sys
import urllib.parse
import urllib.request

RUTA_API = "/api/v3/core/users/"
POR_PAGINA = 200
MAX_PAGINAS = 500


class Fallo(Exception):
    """Algo que impide escribir los nombres (se dice sin el token)."""


def comprobar_url(url):
    u = urllib.parse.urlsplit(url)
    if u.scheme == "https":
        return
    if u.scheme == "http" and u.hostname in ("localhost", "127.0.0.1"):
        return
    raise Fallo(f"solo HTTPS (o HTTP hacia localhost): {u.scheme}://{u.hostname}")


def leer_usuarios(url, token, ruta=None, ca=None, abrir=None):
    """[(sujeto, nombre)] de todos los usuarios (de `ruta`, si se da). `abrir`: para las pruebas."""
    comprobar_url(url)
    contexto = ssl.create_default_context(cafile=ca) if url.startswith("https") else None
    if abrir is None:
        def abrir(peticion):
            return urllib.request.urlopen(peticion, timeout=30, context=contexto)
    salida = []
    pagina = 1
    for _ in range(MAX_PAGINAS):
        consulta = {"page": str(pagina), "page_size": str(POR_PAGINA)}
        if ruta:
            consulta["path"] = ruta
        peticion = urllib.request.Request(
            url.rstrip("/") + RUTA_API + "?" + urllib.parse.urlencode(consulta),
            headers={"Authorization": f"Bearer {token}", "Accept": "application/json"})
        try:
            with abrir(peticion) as r:
                datos = json.loads(r.read().decode("utf-8"))
        except (OSError, ValueError) as e:
            raise Fallo(f"el proveedor no dio la página {pagina}: {type(e).__name__}") from None
        for u in datos.get("results", []):
            if ruta and u.get("path") != ruta:
                continue
            sujeto = u.get("uid")
            nombre = (u.get("name") or u.get("username") or "").strip()
            if not isinstance(sujeto, str) or not sujeto or not nombre:
                raise Fallo("un usuario sin uid, o sin nombre ni usuario")
            if "\t" in nombre or "\n" in nombre:
                raise Fallo(f"el nombre del sujeto {sujeto} lleva un tabulador o un salto de línea")
            salida.append((sujeto, nombre))
        siguiente = (datos.get("pagination") or {}).get("next")
        if not siguiente:
            break
        pagina = int(siguiente)
    else:
        raise Fallo(f"más de {MAX_PAGINAS} páginas")
    vistos = set()
    for sujeto, _ in salida:
        if sujeto in vistos:
            raise Fallo(f"el sujeto {sujeto} está dos veces")
        vistos.add(sujeto)
    return sorted(salida)


def main(argv, entrada=None, abrir=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--url", required=True)
    p.add_argument("--salida", required=True)
    p.add_argument("--ruta")
    p.add_argument("--ca")
    try:
        a = p.parse_args(argv)
    except SystemExit as e:
        return 0 if e.code == 0 else 2
    token = (entrada if entrada is not None else sys.stdin).readline().strip()
    if not token:
        print("nombres-idp: falta el token, por la entrada estándar", file=sys.stderr)
        return 2
    try:
        usuarios = leer_usuarios(a.url, token, a.ruta, a.ca, abrir)
        fd = os.open(a.salida, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except (Fallo, OSError) as e:
        print(f"nombres-idp: {e}", file=sys.stderr)
        return 1
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        for sujeto, nombre in usuarios:
            f.write(f"{sujeto}\t{nombre}\n")
    print(f"nombres-idp: {len(usuarios)} personas en {a.salida}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
