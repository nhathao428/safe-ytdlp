'use strict';

const { UrlValidationError, HostNotAllowedError } = require('./errors');

const DEFAULT_PROTOCOLS = Object.freeze(['http:', 'https:']);
const DEFAULT_PORTS = Object.freeze(['', '80', '443']);
const DEFAULT_MAX_URL_LENGTH = 2048;

// A single DNS label: alphanumeric, inner hyphens allowed, max 63 characters.
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

// Host forms that a resolver would read as a raw IP address.
const IPV4_DOTTED_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const ALL_DIGITS_RE = /^\d+$/;
const HEX_RE = /^0[xX][0-9a-fA-F]+$/;
const NUMERIC_DOTTED_RE = /^\d+(?:\.\d+)*$/;

// Whitespace plus C0/C1 control characters, including the CR and LF used in
// header/request splitting payloads.
const CONTROL_OR_SPACE_RE = new RegExp('[\\s\\x00-\\x1F\\x7F-\\x9F]');

/**
 * Strip the optional root label so `example.com.` and `example.com` compare
 * equal.
 *
 * @param {string} hostname
 * @returns {string}
 */
function stripRootDot(hostname) {
  return hostname.endsWith('.') ? hostname.slice(0, -1) : hostname;
}

/**
 * True when the hostname is an IP literal in any notation a resolver accepts:
 * bracketed IPv6, dotted quad, bare decimal (`2130706433`), hexadecimal
 * (`0x7f000001`) or short dotted forms (`127.1`).
 *
 * The allowlist is written in names, so IP literals are always rejected. They
 * are the usual way to reach `169.254.169.254` or `127.0.0.1` while still
 * satisfying a naive suffix check.
 *
 * @param {string} hostname lowercased, root dot already stripped
 * @returns {boolean}
 */
function isIpLiteral(hostname) {
  if (hostname.startsWith('[')) return true;
  if (hostname.includes(':')) return true;
  if (IPV4_DOTTED_RE.test(hostname)) return true;
  if (ALL_DIGITS_RE.test(hostname)) return true;
  if (HEX_RE.test(hostname)) return true;
  if (NUMERIC_DOTTED_RE.test(hostname)) return true;
  return false;
}

/**
 * True when `hostname` is `allowed` itself or a subdomain of it.
 *
 * The comparison happens on label boundaries. A plain `endsWith(allowed)`
 * check would accept `notexample.com` for an allowlist entry of `example.com`,
 * which is the exact bypass this function exists to prevent.
 *
 * @param {string} hostname normalized hostname
 * @param {string} allowed normalized allowlist entry
 * @returns {boolean}
 */
function hostMatches(hostname, allowed) {
  if (hostname === allowed) return true;
  return hostname.endsWith('.' + allowed);
}

/**
 * Validate and normalize a single allowlist entry.
 *
 * Entries are registrable host names such as `example.com` or
 * `cdn.example.com`. A leading dot is tolerated and stripped. Wildcards,
 * schemes, paths, ports, userinfo and IP literals are rejected outright, so a
 * malformed entry can never silently widen the allowlist.
 *
 * @param {string} entry
 * @returns {string} the normalized entry
 * @throws {UrlValidationError}
 */
function normalizeAllowedHost(entry) {
  if (typeof entry !== 'string') {
    throw new UrlValidationError('Allowlist entry must be a string');
  }

  let host = entry.trim().toLowerCase();
  if (host.startsWith('.')) host = host.slice(1);
  host = stripRootDot(host);

  if (host === '') {
    throw new UrlValidationError('Allowlist entry must not be empty');
  }
  if (CONTROL_OR_SPACE_RE.test(host)) {
    throw new UrlValidationError(
      'Allowlist entry contains whitespace or control characters: ' + JSON.stringify(entry)
    );
  }
  for (const forbidden of ['*', '/', '\\', '@', ':', '?', '#', '%', '_']) {
    if (host.includes(forbidden)) {
      throw new UrlValidationError(
        'Allowlist entry must be a bare host name, got ' + JSON.stringify(entry)
      );
    }
  }
  if (isIpLiteral(host)) {
    throw new UrlValidationError(
      'Allowlist entry must be a host name, not an IP literal: ' + JSON.stringify(entry)
    );
  }

  const labels = host.split('.');
  if (labels.length < 2) {
    throw new UrlValidationError(
      'Allowlist entry must contain at least two labels: ' + JSON.stringify(entry)
    );
  }
  for (const label of labels) {
    if (!LABEL_RE.test(label)) {
      throw new UrlValidationError(
        'Allowlist entry has an invalid label ' + JSON.stringify(label)
      );
    }
  }

  return host;
}

/**
 * Validate and normalize a whole allowlist.
 *
 * @param {Iterable<string>} entries
 * @returns {string[]} deduplicated, normalized entries
 * @throws {UrlValidationError}
 */
function normalizeAllowlist(entries) {
  if (
    typeof entries === 'string' ||
    entries == null ||
    typeof entries[Symbol.iterator] !== 'function'
  ) {
    throw new UrlValidationError('allowedHosts must be an iterable of host names');
  }

  const normalized = [];
  for (const entry of entries) {
    const host = normalizeAllowedHost(entry);
    if (!normalized.includes(host)) normalized.push(host);
  }
  if (normalized.length === 0) {
    throw new UrlValidationError('allowedHosts must not be empty');
  }
  return normalized;
}

/**
 * Validate a user-supplied URL against the allowlist.
 *
 * Rejections happen in this order: non-strings, over-long input, embedded
 * whitespace or control characters, unparseable URLs, non-http(s) schemes,
 * embedded credentials, malformed or percent-encoded host names, IP literals,
 * unexpected ports, and finally hosts outside the allowlist.
 *
 * @param {string} rawUrl
 * @param {object} options
 * @param {Iterable<string>} options.allowedHosts
 * @param {Iterable<string>} [options.allowedProtocols]
 * @param {Iterable<string|number>} [options.allowedPorts] `''` means the scheme default
 * @param {number} [options.maxUrlLength]
 * @returns {URL} the parsed, normalized URL
 */
function validateUrl(rawUrl, options = {}) {
  const {
    allowedHosts,
    allowedProtocols = DEFAULT_PROTOCOLS,
    allowedPorts = DEFAULT_PORTS,
    maxUrlLength = DEFAULT_MAX_URL_LENGTH,
  } = options;

  const allowlist = normalizeAllowlist(allowedHosts);
  const protocols = new Set(Array.from(allowedProtocols, (p) => String(p).toLowerCase()));
  const ports = new Set(Array.from(allowedPorts, (p) => String(p)));

  if (typeof rawUrl !== 'string') {
    throw new UrlValidationError('URL must be a string');
  }
  if (rawUrl.length === 0) {
    throw new UrlValidationError('URL must not be empty');
  }
  if (rawUrl.length > maxUrlLength) {
    throw new UrlValidationError('URL is longer than the ' + maxUrlLength + ' character limit');
  }
  if (CONTROL_OR_SPACE_RE.test(rawUrl)) {
    throw new UrlValidationError('URL contains whitespace or control characters');
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UrlValidationError('URL is not a valid absolute URL');
  }

  if (!protocols.has(parsed.protocol)) {
    throw new UrlValidationError('URL scheme ' + parsed.protocol + ' is not allowed');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new UrlValidationError('URL must not contain embedded credentials');
  }

  const hostname = stripRootDot(parsed.hostname.toLowerCase());
  if (hostname === '') {
    throw new UrlValidationError('URL has no host');
  }
  if (isIpLiteral(hostname)) {
    throw new HostNotAllowedError(
      'URL host is an IP literal, which is never allowed: ' + hostname,
      hostname
    );
  }
  for (const label of hostname.split('.')) {
    if (!LABEL_RE.test(label)) {
      throw new UrlValidationError(
        'URL host contains an invalid label ' + JSON.stringify(label)
      );
    }
  }
  if (!ports.has(parsed.port)) {
    throw new UrlValidationError(
      'URL port ' + (parsed.port || '(default)') + ' is not allowed'
    );
  }
  if (!allowlist.some((allowed) => hostMatches(hostname, allowed))) {
    throw new HostNotAllowedError('URL host ' + hostname + ' is not on the allowlist', hostname);
  }

  return parsed;
}

module.exports = {
  DEFAULT_PROTOCOLS,
  DEFAULT_PORTS,
  DEFAULT_MAX_URL_LENGTH,
  isIpLiteral,
  hostMatches,
  normalizeAllowedHost,
  normalizeAllowlist,
  validateUrl,
};
