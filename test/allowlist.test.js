'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  isIpLiteral,
  hostMatches,
  normalizeAllowedHost,
  normalizeAllowlist,
  validateUrl,
} = require('../src/allowlist');
const { UrlValidationError, HostNotAllowedError } = require('../src/errors');

const HOSTS = ['example.com', 'cdn.example.org'];

/** Validate against the shared test allowlist. */
function check(url, options = {}) {
  return validateUrl(url, { allowedHosts: HOSTS, ...options });
}

test('accepts an exact allowlisted host', () => {
  assert.equal(check('https://example.com/watch').hostname, 'example.com');
});

test('accepts a subdomain of an allowlisted host', () => {
  assert.equal(check('https://www.example.com/watch').hostname, 'www.example.com');
});

test('accepts a deep subdomain', () => {
  assert.equal(check('https://a.b.c.example.com/x').hostname, 'a.b.c.example.com');
});

test('accepts http as well as https', () => {
  assert.equal(check('http://example.com/').protocol, 'http:');
});

test('normalizes host case', () => {
  assert.equal(check('https://ExAmPlE.CoM/x').hostname, 'example.com');
});

test('tolerates a trailing root dot', () => {
  assert.doesNotThrow(() => check('https://example.com./x'));
});

test('rejects a suffix-only lookalike host', () => {
  // The bug a naive endsWith() check would have.
  assert.throws(() => check('https://notexample.com/x'), HostNotAllowedError);
});

test('rejects a host that merely contains the allowed name', () => {
  assert.throws(() => check('https://example.com.evil.net/x'), HostNotAllowedError);
});

test('rejects a hyphenated lookalike host', () => {
  assert.throws(() => check('https://evil-example.com/x'), HostNotAllowedError);
});

test('rejects an unrelated host', () => {
  assert.throws(() => check('https://attacker.test/x'), HostNotAllowedError);
});

test('rejects the file scheme', () => {
  assert.throws(() => check('file:///etc/passwd'), UrlValidationError);
});

test('rejects the ftp scheme', () => {
  assert.throws(() => check('ftp://example.com/x'), UrlValidationError);
});

test('rejects the gopher scheme', () => {
  assert.throws(() => check('gopher://example.com/x'), UrlValidationError);
});

test('rejects a javascript URL', () => {
  assert.throws(() => check('javascript:alert(1)'), UrlValidationError);
});

test('rejects a data URL', () => {
  assert.throws(() => check('data:text/plain,hello'), UrlValidationError);
});

test('rejects embedded credentials', () => {
  assert.throws(() => check('https://user:pass@example.com/x'), UrlValidationError);
});

test('rejects a userinfo host-confusion payload', () => {
  // Reads as example.com to a human, but the real host is attacker.test.
  // The credentials check catches it before the allowlist is consulted.
  assert.throws(() => check('https://example.com@attacker.test/x'), UrlValidationError);
});

test('rejects an unexpected port', () => {
  assert.throws(() => check('https://example.com:8080/x'), UrlValidationError);
});

test('accepts an explicitly allowed port', () => {
  assert.equal(check('https://example.com:8443/x', { allowedPorts: ['8443'] }).port, '8443');
});

test('accepts the default port written out explicitly', () => {
  // The URL parser drops :443 for https, leaving the empty default.
  assert.equal(check('https://example.com:443/x').port, '');
});

test('rejects an IPv4 literal', () => {
  assert.throws(() => check('http://127.0.0.1/x'), HostNotAllowedError);
});

test('rejects the cloud metadata address', () => {
  assert.throws(() => check('http://169.254.169.254/latest/meta-data/'), HostNotAllowedError);
});

test('rejects an IPv6 literal', () => {
  assert.throws(() => check('http://[::1]/x'), HostNotAllowedError);
});

test('rejects a bare decimal IP', () => {
  assert.throws(() => check('http://2130706433/x'), HostNotAllowedError);
});

test('rejects a hexadecimal IP', () => {
  assert.throws(() => check('http://0x7f000001/x'), HostNotAllowedError);
});

test('rejects a short dotted IP form', () => {
  assert.throws(() => check('http://127.1/x'), HostNotAllowedError);
});

test('decodes a percent-encoded host before matching, not after', () => {
  // The URL parser decodes the host, so the allowlist sees the real name.
  // Matching the raw string instead would let %65 slip past the comparison.
  assert.equal(check('https://exampl%65.com/x').hostname, 'example.com');
});

test('rejects a percent-encoded host that decodes outside the allowlist', () => {
  assert.throws(() => check('https://att%61cker.test/x'), HostNotAllowedError);
});

test('rejects a percent-encoded dot used to forge a subdomain', () => {
  // ex%2eample.com decodes to ex.ample.com, which is not on the allowlist.
  assert.throws(() => check('https://ex%2eample.com/x'), HostNotAllowedError);
});

test('rejects a CRLF injection payload', () => {
  assert.throws(
    () => check('https://example.com/x\r\nHost: attacker.test'),
    UrlValidationError
  );
});

test('rejects a tab inside the URL', () => {
  assert.throws(() => check('https://exam\tple.com/x'), UrlValidationError);
});

test('rejects leading whitespace', () => {
  assert.throws(() => check('  https://example.com/x'), UrlValidationError);
});

test('rejects a relative URL', () => {
  assert.throws(() => check('/etc/passwd'), UrlValidationError);
});

test('rejects an empty URL', () => {
  assert.throws(() => check(''), UrlValidationError);
});

test('rejects a non-string URL', () => {
  assert.throws(() => check(null), UrlValidationError);
  assert.throws(() => check(42), UrlValidationError);
  assert.throws(() => check({}), UrlValidationError);
});

test('rejects an over-long URL', () => {
  const long = 'https://example.com/' + 'a'.repeat(3000);
  assert.throws(() => check(long), UrlValidationError);
});

test('honours a custom maxUrlLength', () => {
  assert.throws(() => check('https://example.com/aaaa', { maxUrlLength: 10 }), UrlValidationError);
});

test('preserves the query string in the normalized URL', () => {
  assert.equal(check('https://example.com/w?v=abc&t=1').search, '?v=abc&t=1');
});

test('returns a URL instance', () => {
  assert.ok(check('https://example.com/x') instanceof URL);
});

test('isIpLiteral covers the notations we care about', () => {
  assert.equal(isIpLiteral('127.0.0.1'), true);
  assert.equal(isIpLiteral('[::1]'), true);
  assert.equal(isIpLiteral('2130706433'), true);
  assert.equal(isIpLiteral('0x7f000001'), true);
  assert.equal(isIpLiteral('127.1'), true);
  assert.equal(isIpLiteral('example.com'), false);
});

test('hostMatches only matches on label boundaries', () => {
  assert.equal(hostMatches('example.com', 'example.com'), true);
  assert.equal(hostMatches('www.example.com', 'example.com'), true);
  assert.equal(hostMatches('notexample.com', 'example.com'), false);
  assert.equal(hostMatches('example.com.evil.net', 'example.com'), false);
});

test('normalizeAllowedHost strips a leading dot and lowercases', () => {
  assert.equal(normalizeAllowedHost('.Example.COM'), 'example.com');
});

test('normalizeAllowedHost strips a trailing root dot', () => {
  assert.equal(normalizeAllowedHost('example.com.'), 'example.com');
});

test('normalizeAllowedHost rejects a wildcard entry', () => {
  assert.throws(() => normalizeAllowedHost('*.example.com'), UrlValidationError);
});

test('normalizeAllowedHost rejects an entry with a scheme', () => {
  assert.throws(() => normalizeAllowedHost('https://example.com'), UrlValidationError);
});

test('normalizeAllowedHost rejects an entry with a path', () => {
  assert.throws(() => normalizeAllowedHost('example.com/videos'), UrlValidationError);
});

test('normalizeAllowedHost rejects an entry with a port', () => {
  assert.throws(() => normalizeAllowedHost('example.com:443'), UrlValidationError);
});

test('normalizeAllowedHost rejects an IP literal entry', () => {
  assert.throws(() => normalizeAllowedHost('127.0.0.1'), UrlValidationError);
});

test('normalizeAllowedHost rejects a single-label entry', () => {
  assert.throws(() => normalizeAllowedHost('localhost'), UrlValidationError);
});

test('normalizeAllowedHost rejects an empty entry', () => {
  assert.throws(() => normalizeAllowedHost('   '), UrlValidationError);
});

test('normalizeAllowlist deduplicates equivalent entries', () => {
  assert.deepEqual(normalizeAllowlist(['example.com', '.Example.com', 'a.example.com']), [
    'example.com',
    'a.example.com',
  ]);
});

test('normalizeAllowlist rejects a bare string', () => {
  assert.throws(() => normalizeAllowlist('example.com'), UrlValidationError);
});

test('normalizeAllowlist rejects an empty list', () => {
  assert.throws(() => normalizeAllowlist([]), UrlValidationError);
});

test('errors carry a stable machine-readable code', () => {
  try {
    check('https://attacker.test/x');
    assert.fail('should have thrown');
  } catch (err) {
    assert.equal(err.code, 'E_HOST_NOT_ALLOWED');
    assert.equal(err.hostname, 'attacker.test');
  }
});
