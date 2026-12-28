# Testing

## Fast local checks (while building on the Dell)

- `python3 -I tools/brain/fast_guard.py` — runs clean-copy word/link checks, plain-English user-text checks, Python syntax/lint checks, UI build checks (when `ui/` or `package.json` changes), and `cargo fmt --check` + `cargo check` (when Rust files change).
- `bash release/check.sh` — runs release Version-file tests.
- `bash tools/brain/check.sh` — runs three-repo guard and clean-copy unit tests.
- Targeted single unit test files while iterating.

## Required checks on GitHub (`OffbeatOrphan/Kaiju-Player_Linux`)

Listed in `.github/required-checks.txt` and enforced on pull requests to `main`:
- `Small tests: app`
- `Small tests: release`
- `Small tests: brain`
- `Small tests`
