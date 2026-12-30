# Security

## How to report a vulnerability

**Do not open a public issue.** Use GitHub's private reporting: the repository's *Security* tab,
*Report a vulnerability*. Only the project's maintainers see it.

Say, if you can:
- which part (the browser editor, the server, the session, the gateway to the daemon…) and which version or commit;
- how to reproduce it, and what someone who exploits it gains;
- whether it is already public somewhere.

We respond as soon as we can, say whether we confirm it, and agree with you on when the fix is published.

## What is not part of this repository

mae-web talks to [MAE](https://github.com/cuttlefisch/mae) (`mae-daemon`), which stores the knowledge bases,
enforces permissions and signs history. A vulnerability in the daemon is reported, privately too, in the MAE
repository.

## Versions

The `main` branch is maintained. Security fixes land on `main`; there are no branches for earlier versions.
