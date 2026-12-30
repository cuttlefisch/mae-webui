# Contributing to mae-webui

Thanks for wanting to contribute. The full guide (how to build, how to test, the development environment with a
real `mae-daemon`, and the code conventions) is in [docs/contribuir.org](docs/contribuir.org). What follows is
what each pull request is asked for.

## Before opening a pull request

- **An issue first** for anything that isn't small: so the approach is agreed before code is written.
- **Tests that fail without the change.** Every fix brings a test that fails without it and passes with it; every
  new feature, its own. Test at the cheapest tier that sees the behaviour: logic in pure functions with unit
  tests; the browser, only for what only the browser sees.
- **No tests that depend on the clock** or on fixed waits: wait for something that happens and is visible.
- **`npm run check` green** (types, linter, format and unit tests) and `python3 -m unittest discover -s
  pruebas`.
- **Signed commits**, with a message that says what changes and why.
- **Architecture decisions**, in a new ADR or a dated amendment to an existing one
  ([adrs/](adrs/README.org)).
- **Nothing that should not be public**: no secrets, no personal data, no details of a specific installation.
  `gitleaks` runs in continuous integration.

## The repository is SHA-256

mae-webui uses Git's **SHA-256** object format, not SHA-1: commit identifiers are 64 hexadecimal characters.
You need **Git 2.42 or later** (from that version SHA-256 stops being experimental). A fresh clone takes the
format on its own (`git clone` reads it from the server); a SHA-1 repository cannot be pushed here, nor merged
with this one: to bring work from a SHA-1 one, do it as a patch (`git format-patch` and `git am`) or with
`git fast-export | git fast-import` into a new repository created with `git init --object-format=sha256`. To
check: `git rev-parse --show-object-format` says `sha256`.

## Identities and signatures

Every commit is **signed**, and each identity signs with **its own key**. GitHub has to be able to verify the
signature: the main branch only accepts verified commits.

### People

1. An SSH (or GPG) key of yours for signing: `ssh-keygen -t ed25519 -C "<your name> signing"`.
2. Add it to your GitHub account as a **Signing Key** (Settings → SSH and GPG keys → New SSH key → Key type:
   Signing Key). An authentication key does not work for signing, or the other way around.
3. In your clone:

   ```sh
   git config user.name  "<your name>"
   git config user.email "<your GitHub no-reply address or your own>"
   git config gpg.format ssh
   git config user.signingkey ~/.ssh/<your key>.pub
   git config commit.gpgsign true
   ```

### AI agents

An agent (a programming assistant that makes commits) is **a separate identity** from the person who directs
it, never theirs:

- **Its name**: the person's name followed by "(agente)", for example `Ana Pérez (agente)`, with the same
  GitHub no-reply address. That way each commit shows who wrote it.
- **Its own signing key**, created for it and added as a *Signing Key* to the account of the person who
  directs it. An agent never signs with a person's key.
- **Its own push access**, as narrow as possible: a *deploy key* with write access to this repository and no
  other (Settings → Deploy keys), or a fine-grained token limited to it. Never the person's SSH key, which
  opens all their repositories. GitHub does not allow the same key to be used as a *deploy key* and as a
  signing key: they are two keys.
- **No attribution trailers** in commit messages or pull requests (an assistant's `Co-Authored-By:`,
  "Generated with…"): the author identity already says so.
- **Does not merge**: an agent's pull request is reviewed and merged by a person.

In the agent's clone:

```sh
git config user.name  "<person> (agente)"
git config user.email "<the person's GitHub no-reply address>"
git config gpg.format ssh
git config user.signingkey ~/.ssh/<the agent's signing key>.pub
git config commit.gpgsign true
git config core.sshCommand "ssh -i ~/.ssh/<the agent's deploy key> -o IdentitiesOnly=yes"
```

## Language

Code, comments, documentation and ADRs are in **English**. The UI ships both languages, with English as the
default and Spanish chosen per person. Issues and pull requests may be written in English or Spanish. Commit
history is not rewritten.

## Security issues

Never in a public issue: see [SECURITY.md](SECURITY.md).

## Code of conduct

Everyone who takes part in the project agrees to respect the [code of conduct](CODE_OF_CONDUCT.md).

## License

By contributing, you accept that your contribution is published under the project's license,
[GPL-3.0](LICENSE).
