# Contributing

Thanks for taking a look. This is a small, deliberately narrow package, so a
few things are worth saying up front.

## Before you write code

Open an issue first if the change adds a feature or alters validation
behaviour. The scope of this package is intentionally tight — it wraps
`yt-dlp` safely and does nothing else — and the fastest way to have a pull
request declined is for it to add something outside that scope.

Bug fixes and test improvements need no discussion. Send them straight in.

## Running the tests

```bash
npm test
```

That is the whole setup. There are no dependencies to install, no network
access required, and `yt-dlp` does not need to be present: the suite uses the
running Node binary as a stand-in for the executable.

If a test needs the network or a real `yt-dlp`, it does not belong here.

## Standards for a change

**Every behaviour change needs a test that fails without it.** For a security
fix this is not negotiable — the test is the thing that stops the bug coming
back a year from now.

**Do not add runtime dependencies.** Zero dependencies is a feature of this
package, not an accident. A dependency is a supply chain risk that the people
using a security wrapper did not sign up for.

**Keep the error codes stable.** Callers map `err.code` to HTTP statuses.
Renaming `E_HOST_NOT_ALLOWED` breaks their code silently. Adding a new code is
fine; changing an existing one is a breaking change.

**Comments should explain why, not what.** The existing code comments say
things like "a plain endsWith would accept notexample.com" — that is the kind
of comment worth writing, because the reason is not visible from the code.

## Security-sensitive areas

Changes to these files get read carefully, and will be slower to merge:

- `src/allowlist.js` — host matching and URL validation
- `src/run.js` — process spawning, the `--` separator, resource limits

If you are changing one of them, explain in the pull request what attack the
change affects and how the new tests cover it.

## Commit messages

Conventional-commit style, lowercase:

```
fix: reject IPv6 hosts written without brackets
test: cover percent-encoded dot in host names
docs: clarify DNS rebinding limitation
```

## Reporting a vulnerability

Do not open a public issue. See [SECURITY.md](SECURITY.md).
