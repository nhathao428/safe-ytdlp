'use strict';

// A stand-in for the yt-dlp binary, used by the test suite.
//
// Real flags such as `--dump-single-json` are passed through to it, so it has
// to be a script file rather than `node -e`: Node would reject unknown options
// of its own before ever running inline source.
//
// It never touches the network. It inspects the flags it was given and prints
// a fixed payload, which is enough to exercise the wrapper's parsing.

const args = process.argv.slice(2);
const separator = args.indexOf('--');
const flags = separator === -1 ? args : args.slice(0, separator);
const url = separator === -1 ? '' : args[separator + 1] || '';

if (flags.includes('--fail')) {
  process.stderr.write('stub failure\n');
  process.exit(1);
}

// `--not-json` is checked first so a test can force malformed output even
// while the wrapper is asking for JSON.
if (flags.includes('--not-json')) {
  process.stdout.write('not json');
} else if (flags.includes('--dump-single-json')) {
  process.stdout.write(JSON.stringify({ id: 'abc', title: 'T', webpage_url: url }));
} else if (flags.includes('--get-url')) {
  process.stdout.write('https://a.example.com/1\nhttps://a.example.com/2\n\n');
} else {
  process.stdout.write(JSON.stringify({ flags: flags, url: url }));
}
