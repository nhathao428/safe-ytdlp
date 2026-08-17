'use strict';

const { spawn } = require('child_process');

const {
  ArgumentValidationError,
  TimeoutError,
  OutputLimitError,
  ProcessError,
  AbortError,
} = require('./errors');

const NUL = String.fromCharCode(0);
const NEWLINE_RE = new RegExp('[\\r\\n]');

const DEFAULT_TIMEOUT_MS = 60000;
const DEFAULT_KILL_GRACE_MS = 5000;
const DEFAULT_MAX_STDOUT_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_STDERR_BYTES = 1 * 1024 * 1024;

// Variables the child genuinely needs to start and resolve its own binary.
// Everything else in `process.env` stays behind, so a leaked `AWS_SECRET_*` or
// database URL never reaches a subprocess that talks to the internet.
const SAFE_ENV_KEYS = Object.freeze([
  'PATH',
  'HOME',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'SystemRoot',
  'windir',
  'COMSPEC',
  'PATHEXT',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
]);

/**
 * Build a minimal environment for the child process.
 *
 * @param {NodeJS.ProcessEnv} [source=process.env]
 * @returns {NodeJS.ProcessEnv}
 */
function minimalEnv(source = process.env) {
  const env = {};
  for (const key of SAFE_ENV_KEYS) {
    if (typeof source[key] === 'string') env[key] = source[key];
  }
  return env;
}

/**
 * Validate the caller-supplied CLI arguments.
 *
 * These come from application code rather than end users, but validating them
 * keeps a templated config value from turning into an arbitrary flag. When
 * `allowedFlags` is supplied, every argument that looks like a flag must be on
 * that list.
 *
 * @param {string[]} args
 * @param {Iterable<string>|null} [allowedFlags]
 * @returns {string[]} a defensive copy
 * @throws {ArgumentValidationError}
 */
function validateArgs(args, allowedFlags = null) {
  if (!Array.isArray(args)) {
    throw new ArgumentValidationError('args must be an array of strings');
  }

  const flagSet = allowedFlags ? new Set(allowedFlags) : null;

  return args.map((arg, index) => {
    if (typeof arg !== 'string') {
      throw new ArgumentValidationError('args[' + index + '] must be a string');
    }
    if (arg.includes(NUL)) {
      throw new ArgumentValidationError(
        'args[' + index + '] must not contain a NUL byte'
      );
    }
    if (NEWLINE_RE.test(arg)) {
      throw new ArgumentValidationError(
        'args[' + index + '] must not contain a newline'
      );
    }
    if (arg === '--') {
      throw new ArgumentValidationError(
        'args must not contain the "--" separator; it is added automatically'
      );
    }
    if (flagSet && arg.startsWith('-')) {
      const name = arg.split('=', 1)[0];
      if (!flagSet.has(name)) {
        throw new ArgumentValidationError(
          'Flag ' + JSON.stringify(name) + ' is not on the allowed flag list'
        );
      }
    }
    return arg;
  });
}

/**
 * Collect a readable stream into a string, enforcing a hard byte cap.
 *
 * @param {import('stream').Readable} stream
 * @param {string} name for the error message
 * @param {number} limitBytes
 * @param {(err: Error) => void} onOverflow
 * @returns {{ text: () => string, bytes: () => number }}
 */
function captureCapped(stream, name, limitBytes, onOverflow) {
  const chunks = [];
  let bytes = 0;
  let overflowed = false;

  stream.on('data', (chunk) => {
    if (overflowed) return;
    bytes += chunk.length;
    if (bytes > limitBytes) {
      overflowed = true;
      // Keep the prefix so callers still get a usable error message.
      const keep = chunk.length - (bytes - limitBytes);
      if (keep > 0) chunks.push(chunk.subarray(0, keep));
      onOverflow(
        new OutputLimitError(
          name + ' exceeded the ' + limitBytes + ' byte limit',
          name,
          limitBytes
        )
      );
      return;
    }
    chunks.push(chunk);
  });

  return {
    text: () => Buffer.concat(chunks).toString('utf8'),
    bytes: () => bytes,
  };
}

/**
 * Spawn `yt-dlp` (or any compatible binary) safely and collect its output.
 *
 * The security-relevant decisions live here:
 *
 * - `shell: false` with an argv array. Nothing is ever concatenated into a
 *   command string, so shell metacharacters in the URL are inert.
 * - The URL is placed after a literal `--` separator, so a URL beginning with
 *   a dash is treated as a positional operand rather than as a flag. Without
 *   it, a crafted input could inject options such as `--exec`.
 * - A wall-clock timeout escalates SIGTERM to SIGKILL, so a hung or
 *   deliberately slow endpoint cannot pin a process forever.
 * - stdout and stderr are capped, so a hostile server cannot drive the parent
 *   process out of memory by streaming endlessly.
 * - The child receives a minimal environment rather than the parent's.
 *
 * @param {object} options
 * @param {string} options.url the already-validated URL
 * @param {string} [options.binary='yt-dlp']
 * @param {string[]} [options.args=[]]
 * @param {Iterable<string>|null} [options.allowedFlags=null]
 * @param {number} [options.timeoutMs=60000]
 * @param {number} [options.killGraceMs=5000] SIGTERM to SIGKILL grace period
 * @param {number} [options.maxStdoutBytes]
 * @param {number} [options.maxStderrBytes]
 * @param {NodeJS.ProcessEnv} [options.env] defaults to a minimal environment
 * @param {string} [options.cwd]
 * @param {AbortSignal} [options.signal]
 * @param {boolean} [options.rejectOnNonZeroExit=true]
 * @returns {Promise<{stdout: string, stderr: string, exitCode: number|null, signal: string|null, durationMs: number}>}
 */
function runYtdlp(options = {}) {
  const {
    url,
    binary = 'yt-dlp',
    args = [],
    allowedFlags = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    killGraceMs = DEFAULT_KILL_GRACE_MS,
    maxStdoutBytes = DEFAULT_MAX_STDOUT_BYTES,
    maxStderrBytes = DEFAULT_MAX_STDERR_BYTES,
    env,
    cwd,
    signal,
    rejectOnNonZeroExit = true,
  } = options;

  if (typeof url !== 'string' || url === '') {
    return Promise.reject(new ArgumentValidationError('url must be a non-empty string'));
  }
  if (url.includes(NUL)) {
    return Promise.reject(new ArgumentValidationError('url must not contain a NUL byte'));
  }
  if (typeof binary !== 'string' || binary === '') {
    return Promise.reject(new ArgumentValidationError('binary must be a non-empty string'));
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return Promise.reject(new ArgumentValidationError('timeoutMs must be a positive number'));
  }

  let safeArgs;
  try {
    safeArgs = validateArgs(args, allowedFlags);
  } catch (err) {
    return Promise.reject(err);
  }

  if (signal && signal.aborted) {
    return Promise.reject(new AbortError('Job was aborted before it started'));
  }

  // The `--` separator is what makes a leading-dash URL harmless.
  const argv = safeArgs.concat(['--', url]);
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(binary, argv, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: env || minimalEnv(),
        cwd,
      });
    } catch (err) {
      reject(err);
      return;
    }

    let settled = false;
    let failure = null;
    let timedOut = false;
    let timeoutTimer = null;
    let killTimer = null;

    const cleanup = () => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    /**
     * Ask the child to stop, then make sure it actually does. A process that
     * ignores SIGTERM is killed outright once the grace period elapses.
     */
    const terminate = () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
        }
      }, killGraceMs);
      if (killTimer.unref) killTimer.unref();
    };

    const fail = (err) => {
      if (failure) return;
      failure = err;
      terminate();
    };

    function onAbort() {
      fail(new AbortError('Job was aborted by the caller'));
    }

    const stdout = captureCapped(child.stdout, 'stdout', maxStdoutBytes, fail);
    const stderr = captureCapped(child.stderr, 'stderr', maxStderrBytes, fail);

    timeoutTimer = setTimeout(() => {
      timedOut = true;
      fail(new TimeoutError('Process exceeded the ' + timeoutMs + 'ms timeout', timeoutMs));
    }, timeoutMs);
    if (timeoutTimer.unref) timeoutTimer.unref();

    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    child.on('close', (code, signalCode) => {
      if (settled) return;
      settled = true;
      cleanup();

      if (failure) {
        if (timedOut && failure instanceof TimeoutError) failure.stderr = stderr.text();
        reject(failure);
        return;
      }

      const result = {
        stdout: stdout.text(),
        stderr: stderr.text(),
        exitCode: code,
        signal: signalCode,
        durationMs: Date.now() - startedAt,
      };

      if (rejectOnNonZeroExit && code !== 0) {
        reject(
          new ProcessError(
            'Process exited with ' +
              (signalCode ? 'signal ' + signalCode : 'code ' + code),
            { exitCode: code, signal: signalCode, stderr: result.stderr }
          )
        );
        return;
      }

      resolve(result);
    });
  });
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_KILL_GRACE_MS,
  DEFAULT_MAX_STDOUT_BYTES,
  DEFAULT_MAX_STDERR_BYTES,
  SAFE_ENV_KEYS,
  minimalEnv,
  validateArgs,
  runYtdlp,
};
