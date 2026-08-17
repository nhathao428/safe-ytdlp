'use strict';

const errors = require('./errors');
const allowlist = require('./allowlist');
const run = require('./run');
const { Semaphore } = require('./semaphore');

/**
 * A hardened front door to `yt-dlp`.
 *
 * One instance owns one policy: an allowlist, a concurrency budget and a set
 * of resource limits. Create it once at startup and share it, so the
 * concurrency cap actually means something process-wide.
 *
 * @example
 * const client = new SafeYtdlp({
 *   allowedHosts: ['tiktok.com', 'facebook.com'],
 *   concurrency: 2,
 *   maxQueue: 20,
 * });
 * const info = await client.getInfo(req.body.url);
 */
class SafeYtdlp {
  /**
   * @param {object} options
   * @param {Iterable<string>} options.allowedHosts host names, subdomains included
   * @param {string} [options.binary='yt-dlp']
   * @param {number} [options.concurrency=2]
   * @param {number} [options.maxQueue=Infinity]
   * @param {number} [options.timeoutMs=60000]
   * @param {number} [options.killGraceMs=5000]
   * @param {number} [options.maxStdoutBytes]
   * @param {number} [options.maxStderrBytes]
   * @param {number} [options.maxUrlLength=2048]
   * @param {Iterable<string>} [options.allowedProtocols]
   * @param {Iterable<string|number>} [options.allowedPorts]
   * @param {Iterable<string>|null} [options.allowedFlags=null]
   * @param {string[]} [options.baseArgs] prepended to every invocation
   */
  constructor(options = {}) {
    const {
      allowedHosts,
      binary = 'yt-dlp',
      concurrency = 2,
      maxQueue = Infinity,
      timeoutMs = run.DEFAULT_TIMEOUT_MS,
      killGraceMs = run.DEFAULT_KILL_GRACE_MS,
      maxStdoutBytes = run.DEFAULT_MAX_STDOUT_BYTES,
      maxStderrBytes = run.DEFAULT_MAX_STDERR_BYTES,
      maxUrlLength = allowlist.DEFAULT_MAX_URL_LENGTH,
      allowedProtocols = allowlist.DEFAULT_PROTOCOLS,
      allowedPorts = allowlist.DEFAULT_PORTS,
      allowedFlags = null,
      baseArgs = ['--no-playlist', '--no-warnings'],
    } = options;

    // Normalize the allowlist eagerly so a typo fails at startup, not on the
    // first request in production.
    this.allowedHosts = allowlist.normalizeAllowlist(allowedHosts);
    this.binary = binary;
    this.timeoutMs = timeoutMs;
    this.killGraceMs = killGraceMs;
    this.maxStdoutBytes = maxStdoutBytes;
    this.maxStderrBytes = maxStderrBytes;
    this.maxUrlLength = maxUrlLength;
    this.allowedProtocols = Array.from(allowedProtocols);
    this.allowedPorts = Array.from(allowedPorts);
    this.allowedFlags = allowedFlags ? Array.from(allowedFlags) : null;
    this.baseArgs = run.validateArgs(baseArgs, null);
    this.semaphore = new Semaphore(concurrency, { maxQueue });
  }

  /** @returns {{active: number, queued: number, limit: number}} live counters */
  get stats() {
    return {
      active: this.semaphore.active,
      queued: this.semaphore.queued,
      limit: this.semaphore.limit,
    };
  }

  /**
   * Validate a URL against this instance's policy without running anything.
   *
   * @param {string} rawUrl
   * @returns {URL}
   * @throws {errors.UrlValidationError|errors.HostNotAllowedError}
   */
  validateUrl(rawUrl) {
    return allowlist.validateUrl(rawUrl, {
      allowedHosts: this.allowedHosts,
      allowedProtocols: this.allowedProtocols,
      allowedPorts: this.allowedPorts,
      maxUrlLength: this.maxUrlLength,
    });
  }

  /**
   * Validate the URL, wait for a concurrency slot, then run the binary.
   *
   * Validation happens *before* queueing, so a bad URL fails fast instead of
   * occupying a queue slot behind legitimate work.
   *
   * @param {string} rawUrl
   * @param {object} [options]
   * @param {string[]} [options.args] appended after `baseArgs`
   * @param {number} [options.timeoutMs]
   * @param {AbortSignal} [options.signal]
   * @param {boolean} [options.rejectOnNonZeroExit]
   * @returns {Promise<{stdout: string, stderr: string, exitCode: number|null, signal: string|null, durationMs: number}>}
   */
  async exec(rawUrl, options = {}) {
    const url = this.validateUrl(rawUrl);
    const extraArgs = run.validateArgs(options.args || [], this.allowedFlags);

    return this.semaphore.run(() =>
      run.runYtdlp({
        url: url.href,
        binary: this.binary,
        args: this.baseArgs.concat(extraArgs),
        allowedFlags: null, // already validated above
        timeoutMs: options.timeoutMs || this.timeoutMs,
        killGraceMs: this.killGraceMs,
        maxStdoutBytes: this.maxStdoutBytes,
        maxStderrBytes: this.maxStderrBytes,
        signal: options.signal,
        rejectOnNonZeroExit:
          options.rejectOnNonZeroExit === undefined ? true : options.rejectOnNonZeroExit,
      })
    );
  }

  /**
   * Fetch metadata for a URL as parsed JSON (`yt-dlp --dump-single-json`).
   *
   * @param {string} rawUrl
   * @param {object} [options] forwarded to {@link SafeYtdlp#exec}
   * @returns {Promise<object>}
   */
  async getInfo(rawUrl, options = {}) {
    const result = await this.exec(rawUrl, {
      ...options,
      args: ['--dump-single-json'].concat(options.args || []),
    });
    try {
      return JSON.parse(result.stdout);
    } catch {
      throw new errors.ProcessError('Could not parse yt-dlp JSON output', {
        exitCode: result.exitCode,
        signal: result.signal,
        stderr: result.stderr,
      });
    }
  }

  /**
   * Resolve a direct media URL (`yt-dlp --get-url`).
   *
   * @param {string} rawUrl
   * @param {object} [options] forwarded to {@link SafeYtdlp#exec}
   * @returns {Promise<string[]>} one entry per selected stream
   */
  async getDirectUrls(rawUrl, options = {}) {
    const result = await this.exec(rawUrl, {
      ...options,
      args: ['--get-url'].concat(options.args || []),
    });
    return result.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
  }
}

module.exports = {
  SafeYtdlp,
  Semaphore,
  ...errors,
  ...allowlist,
  ...run,
};
