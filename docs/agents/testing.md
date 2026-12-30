# Testing

## Fast local checks (while building on the Dell)

- `python3 -I tools/brain/fast_guard.py`: clean-copy words and links, plain English in what users read, Python and JavaScript syntax, no address of a home network in the changed files or in any commit not pushed yet, `tsc` (when `ui/` changed and `node_modules` is there), and `cargo fmt --check` + `cargo clippy` as GitHub runs them (when Rust files changed). It also runs before every push.
- `bash release/check.sh`: the release Version-file tests.
- One test file at a time while building:
  - `cargo test -p orochi-player --test app <name>`
  - `npx vitest run --root ui <file>`
  - `python3 -I -m unittest discover -s tools/brain -p 'test_<name>.py'`

## Full runs are GitHub's

Every push to a pull request runs them. The guard refuses all of the brain tools' tests at once (`tools/brain/check.sh`) on the Dell while the repo is public. How the tests stand:

- `python3 -I tools/brain/prwatch.py <number> --now`: one look.
- `python3 -I tools/brain/prwatch.py <number> --watch`: waits for them, 25 minutes at most (`--minutes`), in the background.

It only reads. Its last line starts with `PASSED`, `STILL RUNNING`, `FAILED` or `CANNOT TELL`; tests that still run never end it with an error.

## Required checks on GitHub (`OffbeatOrphan/Orochi-Player-Dev`)

Listed in `.github/required-checks.txt`; all of them pass on the newest commit before a pull request merges into `main`:
- `Small tests: app`
- `Small tests: release`
- `Small tests: brain`
- `Small tests`
