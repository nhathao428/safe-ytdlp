# safe-ytdlp

[![CI](https://github.com/nhathao428/safe-ytdlp/actions/workflows/ci.yml/badge.svg)](https://github.com/nhathao428/safe-ytdlp/actions/workflows/ci.yml)
[![CodeQL](https://github.com/nhathao428/safe-ytdlp/actions/workflows/codeql.yml/badge.svg)](https://github.com/nhathao428/safe-ytdlp/actions/workflows/codeql.yml)
[![Node](https://img.shields.io/badge/node-%3E%3D18-informational)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-informational)](LICENSE)
[![Dependencies](https://img.shields.io/badge/dependencies-0-informational)](package.json)

A hardened wrapper around [`yt-dlp`](https://github.com/yt-dlp/yt-dlp) for Node.js services that accept a URL from an untrusted client.

Zero runtime dependencies. 115 tests, none of which touch the network or need `yt-dlp` installed.

## Why

Handing a user-supplied URL to `yt-dlp` is a bigger decision than it looks. The naive version:

```js
// Do not do this.
exec(`yt-dlp --dump-json ${req.body.url}`);
```

has four separate problems, and this package addresses each one.

| Risk | What goes wrong | Mitigation here |
| --- | --- | --- |
| Command injection | The URL reaches a shell, so `;`, `&&` and backticks execute | `spawn` with an argv array and `shell: false`; nothing is ever concatenated |
| Argument injection | A URL beginning with `-` is parsed as a flag, e.g. `--exec` | A literal `--` separator is inserted before the URL |
| SSRF | The URL points at `127.0.0.1`, `169.254.169.254` or an internal host | Host allowlist matched on label boundaries; IP literals always rejected |
| Resource exhaustion | Slow endpoints pin processes; huge output exhausts memory | Wall-clock timeout with SIGTERM→SIGKILL escalation, FIFO concurrency cap, stdout/stderr byte caps |

## Install

```bash
npm install github:nhathao428/safe-ytdlp
```

`yt-dlp` itself must be on `PATH` (or pass `binary`).

## Usage

```js
const { SafeYtdlp } = require('safe-ytdlp');

const client = new SafeYtdlp({
  allowedHosts: ['tiktok.com', 'facebook.com'],
  concurrency: 2,
  maxQueue: 50,
  timeoutMs: 30000,
});

const info = await client.getInfo(req.body.url);
```

Create the client **once** at startup and share it. The concurrency cap is per instance, so a new client per request would defeat it.

### Handling failures

Every error carries a stable `code`, so you can map failures to HTTP status codes without string matching:

```js
const { SafeYtdlpError } = require('safe-ytdlp');

const STATUS = {
  E_URL_INVALID: 400,
  E_HOST_NOT_ALLOWED: 403,
  E_ARG_INVALID: 400,
  E_TIMEOUT: 504,
  E_OUTPUT_LIMIT: 502,
  E_PROCESS: 502,
  E_QUEUE_FULL: 429,
  E_ABORTED: 499,
};

try {
  const info = await client.getInfo(url);
  res.json(info);
} catch (err) {
  if (err instanceof SafeYtdlpError) {
    res.status(STATUS[err.code] || 500).json({ error: err.code });
  } else {
    res.status(500).json({ error: 'internal' });
  }
}
```

Never return `err.message` or `err.stderr` to the client. `yt-dlp` error output can contain internal paths and resolved addresses.

## API

### `new SafeYtdlp(options)`

| Option | Default | Meaning |
| --- | --- | --- |
| `allowedHosts` | *required* | Host names; subdomains are included automatically |
| `binary` | `'yt-dlp'` | Executable to run |
| `concurrency` | `2` | Maximum simultaneous child processes |
| `maxQueue` | `Infinity` | Maximum waiting jobs before rejecting with `E_QUEUE_FULL` |
| `timeoutMs` | `60000` | Wall-clock budget per job |
| `killGraceMs` | `5000` | Delay between SIGTERM and SIGKILL |
| `maxStdoutBytes` | `8 MiB` | stdout cap |
| `maxStderrBytes` | `1 MiB` | stderr cap |
| `maxUrlLength` | `2048` | Reject longer URLs before parsing |
| `allowedProtocols` | `['http:', 'https:']` | Permitted schemes |
| `allowedPorts` | `['', '80', '443']` | `''` means the scheme default |
| `allowedFlags` | `null` | If set, per-call flags must appear on this list |
| `baseArgs` | `['--no-playlist', '--no-warnings']` | Prepended to every invocation |

### Methods

- `client.getInfo(url, options)` — metadata as parsed JSON.
- `client.getDirectUrls(url, options)` — array of direct media URLs.
- `client.exec(url, options)` — `{ stdout, stderr, exitCode, signal, durationMs }`.
- `client.validateUrl(url)` — validate only, returns a `URL`. Throws on rejection.
- `client.stats` — `{ active, queued, limit }`.

Lower-level pieces are exported too: `validateUrl`, `normalizeAllowlist`, `hostMatches`, `isIpLiteral`, `runYtdlp`, `validateArgs`, `minimalEnv`, `Semaphore`.

## Allowlist semantics

Matching happens on label boundaries, which is the part that is easy to get wrong. With `allowedHosts: ['example.com']`:

| URL host | Result | Why |
| --- | --- | --- |
| `example.com` | accepted | exact match |
| `www.example.com` | accepted | subdomain |
| `notexample.com` | **rejected** | a plain `endsWith` check would have accepted this |
| `example.com.evil.net` | **rejected** | `example.com` is only a prefix here |
| `evil-example.com` | **rejected** | hyphen is not a label boundary |
| `127.0.0.1`, `[::1]`, `2130706433`, `0x7f000001`, `127.1` | **rejected** | IP literals are never allowed, in any notation |
| `https://example.com@attacker.test/` | **rejected** | embedded credentials |
| `https://example.com:8080/` | **rejected** | port not on the list |

Percent-encoding is decoded by the URL parser *before* matching, so `exampl%65.com` is compared as `example.com` and `ex%2eample.com` is compared as `ex.ample.com` — and rejected.

## What this does not do

Being honest about the boundaries:

- **No DNS rebinding protection.** The host is validated by name. A name on your allowlist that resolves to `127.0.0.1` will still be reached. Add egress firewall rules if that is in your threat model.
- **No redirect validation.** `yt-dlp` follows redirects on its own, and this wrapper does not see them.
- **It does not sandbox `yt-dlp`.** If `yt-dlp` itself has a vulnerability, this wrapper does not contain it. Run it as an unprivileged user in a container.
- **No disk quota.** Download size is not capped; only the captured stdout/stderr is.
- **Not a rate limiter.** The semaphore caps concurrency, not requests per user over time.

## Development

```bash
npm test
```

Tests use this Node binary as a `yt-dlp` stand-in, so the suite is hermetic — no network, no `yt-dlp` installation. CI runs Node 18, 20 and 22 on Linux and Windows.

## Security

Found a way past the allowlist or the injection guards? Please report it privately — see [SECURITY.md](SECURITY.md). Do not open a public issue for a vulnerability.

Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
