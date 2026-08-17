'use strict';

/**
 * Base class for every error thrown by safe-ytdlp.
 * Every instance carries a stable, machine-readable `code`.
 */
class SafeYtdlpError extends Error {
  constructor(message, code) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    if (Error.captureStackTrace) Error.captureStackTrace(this, new.target);
  }
}

/** The URL is not a well-formed absolute http(s) URL. */
class UrlValidationError extends SafeYtdlpError {
  constructor(message) {
    super(message, 'E_URL_INVALID');
  }
}

/** The URL parsed fine but its host is not on the allowlist. */
class HostNotAllowedError extends SafeYtdlpError {
  constructor(message, hostname) {
    super(message, 'E_HOST_NOT_ALLOWED');
    this.hostname = hostname;
  }
}

/** A caller-supplied CLI argument failed validation. */
class ArgumentValidationError extends SafeYtdlpError {
  constructor(message) {
    super(message, 'E_ARG_INVALID');
  }
}

/** The child process exceeded its wall-clock budget and was killed. */
class TimeoutError extends SafeYtdlpError {
  constructor(message, timeoutMs) {
    super(message, 'E_TIMEOUT');
    this.timeoutMs = timeoutMs;
  }
}

/** The child process wrote more bytes than the configured cap. */
class OutputLimitError extends SafeYtdlpError {
  constructor(message, stream, limitBytes) {
    super(message, 'E_OUTPUT_LIMIT');
    this.stream = stream;
    this.limitBytes = limitBytes;
  }
}

/** The child process exited non-zero (or died on a signal). */
class ProcessError extends SafeYtdlpError {
  constructor(message, { exitCode = null, signal = null, stderr = '' } = {}) {
    super(message, 'E_PROCESS');
    this.exitCode = exitCode;
    this.signal = signal;
    this.stderr = stderr;
  }
}

/** The concurrency queue is full; the job was rejected instead of queued. */
class QueueLimitError extends SafeYtdlpError {
  constructor(message, maxQueue) {
    super(message, 'E_QUEUE_FULL');
    this.maxQueue = maxQueue;
  }
}

/** The caller aborted the job through an AbortSignal. */
class AbortError extends SafeYtdlpError {
  constructor(message) {
    super(message, 'E_ABORTED');
  }
}

module.exports = {
  SafeYtdlpError,
  UrlValidationError,
  HostNotAllowedError,
  ArgumentValidationError,
  TimeoutError,
  OutputLimitError,
  ProcessError,
  QueueLimitError,
  AbortError,
};
