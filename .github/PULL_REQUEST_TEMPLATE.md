## What this changes

<!-- One or two sentences. What behaviour is different after this PR? -->

## Why

<!-- The problem being solved, not the code being written. -->

## Security impact

<!-- This package exists to block SSRF and injection. Say "none" if that is
     true, but say it deliberately rather than leaving this blank. -->

- [ ] No change to URL validation, allowlist matching, or process spawning
- [ ] Changes validation behaviour, and tests were added to cover it

## Checklist

- [ ] `npm test` passes locally
- [ ] New behaviour has a test that fails without the change
- [ ] Public API changes are reflected in the README
