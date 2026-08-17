'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  SafeYtdlp,
  Semaphore,
  UrlValidationError,
  HostNotAllowedError,
  ArgumentValidationError,
  ProcessError,
  QueueLimitError,
} = require('../src/index');

const path = require('node:path');

const NODE = process.execPath;
const STUB = path.join(__dirname, 'fixtures', 'stub-ytdlp.js');

/**
 * Build a client whose "yt-dlp" is this Node binary running `source`.
 *
 * @param {string} source
 * @param {object} [options]
 * @returns {SafeYtdlp}
 */
function clientRunning(source, options = {}) {
  return new SafeYtdlp({
    allowedHosts: ['example.com'],
    binary: NODE,
    baseArgs: ['-e', source],
    ...options,
  });
}

/**
 * Build a client backed by the stub binary, which accepts real yt-dlp flags.
 *
 * @param {object} [options]
 * @returns {SafeYtdlp}
 */
function clientWithStub(options = {}) {
  return new SafeYtdlp({
    allowedHosts: ['example.com'],
    binary: NODE,
    baseArgs: [STUB],
    ...options,
  });
}

test('the public surface is exported', () => {
  assert.equal(typeof SafeYtdlp, 'function');
  assert.equal(typeof Semaphore, 'function');
  assert.equal(typeof UrlValidationError, 'function');
  assert.equal(typeof HostNotAllowedError, 'function');
});

test('normalizes the allowlist at construction time', () => {
  const client = new SafeYtdlp({ allowedHosts: ['.Example.COM', 'example.com.'] });
  assert.deepEqual(client.allowedHosts, ['example.com']);
});

test('a bad allowlist entry fails at construction, not at request time', () => {
  assert.throws(() => new SafeYtdlp({ allowedHosts: ['*.example.com'] }), UrlValidationError);
  assert.throws(() => new SafeYtdlp({ allowedHosts: [] }), UrlValidationError);
  assert.throws(() => new SafeYtdlp({}), UrlValidationError);
});

test('validateUrl applies the instance policy', () => {
  const client = new SafeYtdlp({ allowedHosts: ['example.com'] });
  assert.equal(client.validateUrl('https://www.example.com/x').hostname, 'www.example.com');
  assert.throws(() => client.validateUrl('https://notexample.com/x'), HostNotAllowedError);
  assert.throws(() => client.validateUrl('http://127.0.0.1/x'), HostNotAllowedError);
});

test('exposes live concurrency counters', () => {
  const client = new SafeYtdlp({ allowedHosts: ['example.com'], concurrency: 4 });
  assert.deepEqual(client.stats, { active: 0, queued: 0, limit: 4 });
});

test('exec rejects a disallowed host before spawning anything', async () => {
  // The binary does not exist, so reaching spawn would surface a different
  // error. Getting HostNotAllowedError proves validation ran first.
  const client = new SafeYtdlp({
    allowedHosts: ['example.com'],
    binary: 'safe-ytdlp-no-such-binary-12345',
  });
  await assert.rejects(() => client.exec('https://attacker.test/x'), HostNotAllowedError);
});

test('exec runs the binary and returns its output', async () => {
  const client = clientRunning('process.stdout.write("hello")');
  const result = await client.exec('https://example.com/x');
  assert.equal(result.stdout, 'hello');
  assert.equal(result.exitCode, 0);
});

test('exec passes the normalized URL to the child', async () => {
  const client = clientRunning('console.log(process.argv[process.argv.length - 1])');
  const result = await client.exec('https://ExAmPlE.com/Watch?v=1');
  assert.equal(result.stdout.trim(), 'https://example.com/Watch?v=1');
});

test('exec releases its slot after a failure', async () => {
  const client = clientRunning('process.exit(1)', { concurrency: 1 });
  await assert.rejects(() => client.exec('https://example.com/x'), ProcessError);
  assert.deepEqual(client.stats, { active: 0, queued: 0, limit: 1 });
});

test('exec enforces the flag allowlist on caller arguments', async () => {
  const client = clientRunning('process.stdout.write("ok")', {
    allowedFlags: ['--get-url'],
  });
  await assert.rejects(
    () => client.exec('https://example.com/x', { args: ['--exec'] }),
    ArgumentValidationError
  );
});

test('exec never exceeds its concurrency limit', async () => {
  const client = clientRunning('setTimeout(() => {}, 60)', { concurrency: 2 });
  const peak = { value: 0 };
  const jobs = Array.from({ length: 8 }, () => {
    const p = client.exec('https://example.com/x');
    peak.value = Math.max(peak.value, client.stats.active);
    return p;
  });
  await Promise.all(jobs);
  assert.ok(peak.value <= 2, 'active was ' + peak.value);
  assert.equal(client.stats.active, 0);
});

test('exec rejects once the queue is full', async () => {
  const client = clientRunning('setTimeout(() => {}, 200)', {
    concurrency: 1,
    maxQueue: 1,
  });
  const running = client.exec('https://example.com/1');
  const queued = client.exec('https://example.com/2');
  await assert.rejects(() => client.exec('https://example.com/3'), QueueLimitError);
  await Promise.all([running, queued]);
});

test('getInfo parses the JSON payload', async () => {
  const info = await clientWithStub().getInfo('https://example.com/x');
  assert.equal(info.id, 'abc');
  assert.equal(info.title, 'T');
});

test('getInfo forwards the validated URL after the separator', async () => {
  const info = await clientWithStub().getInfo('https://ExAmPlE.com/Watch?v=1');
  assert.equal(info.webpage_url, 'https://example.com/Watch?v=1');
});

test('getInfo reports unparseable output as a ProcessError', async () => {
  const client = clientWithStub({ baseArgs: [STUB, '--not-json'] });
  await assert.rejects(() => client.getInfo('https://example.com/x'), ProcessError);
});

test('getInfo still validates the host', async () => {
  await assert.rejects(
    () => clientWithStub().getInfo('https://attacker.test/x'),
    HostNotAllowedError
  );
});

test('getDirectUrls splits and trims the output lines', async () => {
  assert.deepEqual(await clientWithStub().getDirectUrls('https://example.com/x'), [
    'https://a.example.com/1',
    'https://a.example.com/2',
  ]);
});

test('a non-zero exit from the binary surfaces as a ProcessError', async () => {
  const client = clientWithStub({ baseArgs: [STUB, '--fail'] });
  try {
    await client.exec('https://example.com/x');
    assert.fail('should have thrown');
  } catch (err) {
    assert.ok(err instanceof ProcessError);
    assert.equal(err.exitCode, 1);
    assert.match(err.stderr, /stub failure/);
  }
});
