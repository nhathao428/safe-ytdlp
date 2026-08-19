# Security Policy

This package exists to block a specific set of attacks. If one of them gets
through, that is the most serious kind of bug this project can have, and I want
to hear about it before anyone else does.

## Reporting a vulnerability

**Please do not open a public issue for a vulnerability.**

Use GitHub's private reporting instead:

1. Go to the [Security tab](https://github.com/nhathao428/safe-ytdlp/security)
2. Click **Report a vulnerability**

That channel is private until a fix is published.

If you cannot use it, email **nhathao152k5@gmail.com** with `safe-ytdlp
security` in the subject line.

### What to include

- The version you tested
- A minimal input that demonstrates the problem — the URL string or argument
  array is usually enough
- What you expected to be blocked, and what happened instead

### What to expect

I maintain this project alongside university, so I am not going to promise a
response time I cannot keep. Realistically: an acknowledgement within a few
days, and a fix or an explanation of why it is not a vulnerability within two
weeks. If a report is valid and you want credit, I will name you in the release
notes.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | Yes |

This is pre-1.0 software. Only the latest minor version receives fixes.

## What counts as a vulnerability here

In scope, and treated as urgent:

- A URL that passes `validateUrl` but resolves to a host outside the allowlist
- Any input that reaches a shell, or that `yt-dlp` parses as a flag rather than
  as the positional URL
- A way to bypass the IP literal rejection, in any notation
- A way to make the timeout, the concurrency semaphore, or the output byte cap
  fail to apply

Out of scope:

- **DNS rebinding.** Hosts are validated by name. An allowlisted name that
  resolves to a private address will still be reached. This is documented in
  the README and needs to be handled with egress firewall rules.
- **Redirects.** `yt-dlp` follows them itself; this wrapper never sees them.
- **Vulnerabilities in `yt-dlp`.** Report those to the
  [yt-dlp project](https://github.com/yt-dlp/yt-dlp/security). This wrapper
  does not sandbox `yt-dlp`, and does not claim to.
- Anything that requires the attacker to already control the application's own
  configuration, such as the allowlist itself or `baseArgs`.

The "What this does not do" section of the README is deliberately explicit
about these boundaries. A report that a documented limitation exists is not a
vulnerability, but a report that a documented protection fails to hold is.
