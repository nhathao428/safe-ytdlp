'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { runYtdlp, validateArgs, minimalEnv } = require('../src/run');
const {
  ArgumentValidationError,
  TimeoutError,
  OutputLimitError,
  ProcessError,
  AbortError,
} = require('../src/errors');

// Every test below drives the real `spawn` path, but uses this Node binary as
// a stand-in for yt-dlp. That keeps the suite hermetic: no network, and no
// yt-dlp installation required.
const NODE = process.execPath;

/** @param {string} source @returns {string[]} */
const script = (source) => ['-e', source];

const PRINT_ARGV = script('console.log(JSON.stringify(process.argv.slice(1)))');

test('passes the URL through as a single argv entry', async () => {
  const result = await runYtdlp({
    binary: NODE,
    args: PRINT_ARGV,
    url: 'https://example.com/watch?v=abc',
  });
  assert.deepEqual(JSON.parse(result.stdout), ['https://example.com/watch?v=abc']);
});

test('shell metacharacters in the URL stay inert', async () => {
  // With shell:false and an argv array there is no shell to interpret these.
  const hostile = 'https://example.com/a;b$(whoami)|c&&d`e`';
  const result = await runYtdlp({ binary: NODE, args: PRINT_ARGV, url: hostile });
  assert.deepEqual(JSON.parse(result.stdout), [hostile]);
});

test('a URL starting with a dash is treated as a positional operand', async () => {
  // The `--` separator is what stops this being parsed as a flag.
  const result = await runYtdlp({ binary: NODE, args: PRINT_ARGV, url: '--version' });
  assert.deepEqual(JSON.parse(result.stdout), ['--version']);
});

test('caller arguments are placed before the URL', async () => {
  // A plain value rather than a flag: the stand-in binary is Node itself, and
  // Node would reject an unknown option of its own before running the script.
  const result = await runYtdlp({
    binary: NODE,
    args: PRINT_ARGV.concat(['caller-arg']),
    url: 'https://example.com/x',
  });
  // Caller args, then the separator, then the URL last.
  assert.deepEqual(JSON.parse(result.stdout), [
    'caller-arg',
    '--',
    'https://example.com/x',
  ]);
});

test('the URL is always the final argument', async () => {
  const result = await runYtdlp({
    binary: NODE,
    args: PRINT_ARGV.concat(['a', 'b', 'c']),
    url: 'https://example.com/last',
  });
  const argv = JSON.parse(result.stdout);
  assert.equal(argv[argv.length - 1], 'https://example.com/last');
  assert.equal(argv[argv.length - 2], '--');
});

test('resolves with stdout, stderr and timing on success', async () => {
  const result = await runYtdlp({
    binary: NODE,
    args: script('process.stdout.write("out"); process.stderr.write("err")'),
    url: 'https://example.com/x',
  });
  assert.equal(result.stdout, 'out');
  assert.equal(result.stderr, 'err');
  assert.equal(result.exitCode, 0);
  assert.equal(result.signal, null);
  assert.ok(result.durationMs >= 0);
});

test('rejects with ProcessError on a non-zero exit', async () => {
  try {
    await runYtdlp({
      binary: NODE,
      args: script('process.stderr.write("nope"); process.exit(3)'),
      url: 'https://example.com/x',
    });
    assert.fail('should have thrown');
  } catch (err) {
    assert.ok(err instanceof ProcessError);
    assert.equal(err.code, 'E_PROCESS');
    assert.equal(err.exitCode, 3);
    assert.equal(err.stderr, 'nope');
  }
});

test('can resolve instead of rejecting on a non-zero exit', async () => {
  const result = await runYtdlp({
    binary: NODE,
    args: script('process.exit(4)'),
    url: 'https://example.com/x',
    rejectOnNonZeroExit: false,
  });
  assert.equal(result.exitCode, 4);
});

test('rejects with TimeoutError and kills a hanging child', async () => {
  const started = Date.now();
  await assert.rejects(
    () =>
      runYtdlp({
        binary: NODE,
        args: script('setInterval(() => {}, 1000)'),
        url: 'https://example.com/x',
        timeoutMs: 150,
      }),
    TimeoutError
  );
  // The promise settles on child exit, so returning at all proves it died.
  assert.ok(Date.now() - started < 5000);
});

test('escalates to SIGKILL when the child ignores SIGTERM', async () => {
  // On Windows there is no real SIGTERM and the child is terminated outright,
  // so this asserts the outcome (the process dies) rather than the signal.
  await assert.rejects(
    () =>
      runYtdlp({
        binary: NODE,
        args: script('process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'),
        url: 'https://example.com/x',
        timeoutMs: 150,
        killGraceMs: 150,
      }),
    TimeoutError
  );
});

test('rejects with OutputLimitError when stdout exceeds the cap', async () => {
  try {
    await runYtdlp({
      binary: NODE,
      args: script('const b = "x".repeat(1024); for (let i = 0; i < 5000; i++) process.stdout.write(b);'),
      url: 'https://example.com/x',
      maxStdoutBytes: 4096,
    });
    assert.fail('should have thrown');
  } catch (err) {
    assert.ok(err instanceof OutputLimitError);
    assert.equal(err.code, 'E_OUTPUT_LIMIT');
    assert.equal(err.stream, 'stdout');
    assert.equal(err.limitBytes, 4096);
  }
});

test('rejects with OutputLimitError when stderr exceeds the cap', async () => {
  await assert.rejects(
    () =>
      runYtdlp({
        binary: NODE,
        args: script('const b = "e".repeat(1024); for (let i = 0; i < 5000; i++) process.stderr.write(b);'),
        url: 'https://example.com/x',
        maxStderrBytes: 2048,
      }),
    OutputLimitError
  );
});

test('output just under the cap is returned intact', async () => {
  const result = await runYtdlp({
    binary: NODE,
    args: script('process.stdout.write("y".repeat(1000))'),
    url: 'https://example.com/x',
    maxStdoutBytes: 4096,
  });
  assert.equal(result.stdout.length, 1000);
});

test('rejects when the binary does not exist', async () => {
  await assert.rejects(() =>
    runYtdlp({
      binary: 'safe-ytdlp-no-such-binary-12345',
      url: 'https://example.com/x',
    })
  );
});

test('does not leak the parent environment to the child', async () => {
  process.env.SAFE_YTDLP_FAKE_SECRET = 'super-secret-value';
  try {
    const result = await runYtdlp({
      binary: NODE,
      args: script('console.log(process.env.SAFE_YTDLP_FAKE_SECRET || "absent")'),
      url: 'https://example.com/x',
    });
    assert.equal(result.stdout.trim(), 'absent');
  } finally {
    delete process.env.SAFE_YTDLP_FAKE_SECRET;
  }
});

test('minimalEnv keeps only the allowlisted variables', () => {
  const env = minimalEnv({ PATH: '/usr/bin', AWS_SECRET_ACCESS_KEY: 'nope', HOME: '/home/x' });
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'PATH']);
});

test('an explicit env overrides the minimal default', async () => {
  const result = await runYtdlp({
    binary: NODE,
    args: script('console.log(process.env.CUSTOM_VALUE || "absent")'),
    url: 'https://example.com/x',
    env: { ...minimalEnv(), CUSTOM_VALUE: 'present' },
  });
  assert.equal(result.stdout.trim(), 'present');
});

test('rejects immediately when the signal is already aborted', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      runYtdlp({
        binary: NODE,
        args: script('setInterval(() => {}, 1000)'),
        url: 'https://example.com/x',
        signal: controller.signal,
      }),
    AbortError
  );
});

test('aborts a running child through the signal', async () => {
  const controller = new AbortController();
  const promise = runYtdlp({
    binary: NODE,
    args: script('setInterval(() => {}, 1000)'),
    url: 'https://example.com/x',
    signal: controller.signal,
    killGraceMs: 100,
  });
  setTimeout(() => controller.abort(), 50);
  await assert.rejects(() => promise, AbortError);
});

test('rejects an empty or non-string URL', async () => {
  await assert.rejects(() => runYtdlp({ binary: NODE, url: '' }), ArgumentValidationError);
  await assert.rejects(() => runYtdlp({ binary: NODE, url: null }), ArgumentValidationError);
});

test('rejects a non-positive timeout', async () => {
  await assert.rejects(
    () => runYtdlp({ binary: NODE, url: 'https://example.com/x', timeoutMs: 0 }),
    ArgumentValidationError
  );
});

test('validateArgs rejects a non-array', () => {
  assert.throws(() => validateArgs('--flag'), ArgumentValidationError);
});

test('validateArgs rejects non-string entries', () => {
  assert.throws(() => validateArgs(['--flag', 7]), ArgumentValidationError);
});

test('validateArgs rejects a newline inside an argument', () => {
  assert.throws(() => validateArgs(['--flag\nmalicious']), ArgumentValidationError);
});

test('validateArgs rejects a NUL byte inside an argument', () => {
  assert.throws(
    () => validateArgs(['--flag' + String.fromCharCode(0) + 'x']),
    ArgumentValidationError
  );
});

test('validateArgs rejects a caller-supplied separator', () => {
  assert.throws(() => validateArgs(['--']), ArgumentValidationError);
});

test('validateArgs enforces the flag allowlist', () => {
  assert.deepEqual(validateArgs(['--get-url'], ['--get-url']), ['--get-url']);
  assert.throws(() => validateArgs(['--exec'], ['--get-url']), ArgumentValidationError);
});

test('validateArgs matches the flag name before an equals sign', () => {
  assert.deepEqual(validateArgs(['--format=best'], ['--format']), ['--format=best']);
  assert.throws(() => validateArgs(['--exec=rm -rf /'], ['--format']), ArgumentValidationError);
});

test('validateArgs allows non-flag values when a flag allowlist is set', () => {
  assert.deepEqual(validateArgs(['--format', 'best'], ['--format']), ['--format', 'best']);
});

test('validateArgs returns a defensive copy', () => {
  const input = ['--get-url'];
  const output = validateArgs(input);
  output.push('--mutated');
  assert.deepEqual(input, ['--get-url']);
});
