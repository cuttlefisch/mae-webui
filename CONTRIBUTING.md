# Contribuir a mae-webui

Gracias por querer contribuir. La guía completa (cómo construir, cómo probar, el entorno de desarrollo con
`mae-daemon` de verdad y las convenciones del código) está en [docs/contribuir.org](docs/contribuir.org). Lo que
sigue es lo que se pide a cada pull request.

## Antes de abrir un pull request

- **Una incidencia primero** para un cambio que no sea pequeño: así se acuerda el enfoque antes de escribir código.
- **Pruebas que fallan sin el cambio.** Cada arreglo trae una prueba que falla sin él y pasa con él; cada función
  nueva, las suyas. Se prueba al nivel más barato que ve el comportamiento: la lógica en funciones puras con pruebas
  unitarias; el navegador, solo para lo que solo el navegador ve.
- **Sin pruebas que dependan del reloj** ni de esperas fijas: se espera a algo que pasa y se ve.
- **`npm run check` en verde** (tipos, linter, formato y pruebas unitarias) y `python3 -m unittest discover -s
  pruebas`.
- **Commits firmados** y con un mensaje que diga qué cambia y por qué.
- **Las decisiones de arquitectura**, en un ADR nuevo o en una enmienda fechada de uno existente
  ([adrs/](adrs/README.org)).
- **Nada que no deba ser público**: ni secretos, ni datos de personas, ni detalles de una instalación concreta.
  `gitleaks` corre en la integración continua.

## El repositorio es SHA-256

mae-webui usa el formato de objetos **SHA-256** de Git, no SHA-1: los identificadores de los commits tienen 64
caracteres hexadecimales. Hace falta **Git 2.42 o posterior** (desde esa versión SHA-256 deja de ser
experimental). Un clon nuevo toma el formato solo (`git clone` lo lee del servidor); un repositorio SHA-1 no se
puede subir aquí, ni mezclar con este: para traer trabajo de uno SHA-1, como parche (`git format-patch` y
`git am`) o con `git fast-export | git fast-import` en un repositorio nuevo creado con
`git init --object-format=sha256`. Para comprobarlo: `git rev-parse --show-object-format` dice `sha256`.

## Identidades y firmas

Cada commit va **firmado**, y cada identidad firma con **su propia clave**. GitHub tiene que poder comprobar la
firma: la rama principal solo acepta commits verificados.

### Personas

1. Una clave SSH (o GPG) tuya para firmar: `ssh-keygen -t ed25519 -C "<tu nombre> firma"`.
2. Añádela a tu cuenta de GitHub como **Signing Key** (Settings → SSH and GPG keys → New SSH key → Key type:
   Signing Key). Una clave de autenticación no sirve para firmar, y al revés.
3. En tu clon:

   ```sh
   git config user.name  "<tu nombre>"
   git config user.email "<tu dirección de no-reply de GitHub o la tuya>"
   git config gpg.format ssh
   git config user.signingkey ~/.ssh/<tu clave>.pub
   git config commit.gpgsign true
   ```

### Agentes de IA

Un agente (un asistente de programación que hace commits) es **una identidad aparte** de la persona que lo
dirige, nunca la suya:

- **Su nombre**: el de la persona seguido de «(agente)», por ejemplo `Ana Pérez (agente)`, con la misma
  dirección de no-reply de GitHub. Así se ve en cada commit quién lo escribió.
- **Su propia clave de firma**, creada para él y añadida como *Signing Key* a la cuenta de la persona que lo
  dirige. Un agente nunca firma con la clave de una persona.
- **Su propio acceso para subir**, lo más estrecho posible: una *deploy key* con escritura en este repositorio
  y en ningún otro (Settings → Deploy keys), o un token de grano fino limitado a él. Nunca la clave SSH de la
  persona, que abre todos sus repositorios. GitHub no deja usar la misma clave como *deploy key* y como clave
  de firma: son dos claves.
- **Sin líneas de atribución** en los mensajes de commit ni en los pull requests (`Co-Authored-By:` de un
  asistente, «Generated with…»): la identidad del autor ya lo dice.
- **No fusiona**: el pull request de un agente lo revisa y lo fusiona una persona.

En el clon del agente:

```sh
git config user.name  "<persona> (agente)"
git config user.email "<dirección de no-reply de GitHub de la persona>"
git config gpg.format ssh
git config user.signingkey ~/.ssh/<clave de firma del agente>.pub
git config commit.gpgsign true
git config core.sshCommand "ssh -i ~/.ssh/<deploy key del agente> -o IdentitiesOnly=yes"
```

## Idioma

La documentación y los comentarios del proyecto están en español; los identificadores del código nuevo, en
inglés. Las incidencias y los pull requests pueden escribirse en español o en inglés.

## Fallos de seguridad

Nunca en una incidencia pública: ver [SECURITY.md](SECURITY.md).

## Código de conducta

Quien participa en el proyecto se compromete a respetar el [código de conducta](CODE_OF_CONDUCT.md).

## Licencia

Al contribuir, aceptas que tu contribución se publique con la licencia del proyecto,
[GPL-3.0](LICENSE).

---

**In English:** mae-webui's documentation is in Spanish. Issues and pull requests are welcome in English or
Spanish. Each pull request needs tests that fail without the change, a green `npm run check`, and signed commits
that GitHub can verify. The repository uses Git's **SHA-256** object format (Git 2.42 or later). Every identity
signs with its own key: a person with their own signing key; an AI agent as a separate identity, «<person>
(agente)», with its own signing key added to that person's account, its own repository-scoped deploy key for
pushing, no attribution trailers, and its pull requests merged by a person. Report security issues privately (see
[SECURITY.md](SECURITY.md)).
