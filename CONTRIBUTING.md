# Contribuir a mae-web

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

**In English:** mae-web's documentation is in Spanish. Issues and pull requests are welcome in English or
Spanish. Each pull request needs tests that fail without the change, a green `npm run check`, and signed commits.
Report security issues privately (see [SECURITY.md](SECURITY.md)).
