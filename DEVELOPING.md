# Developing Orochi Player

How Orochi Player is built, tested and checked, and how a Version is made.

## What is where

- `src/titan-tree`: everything without a screen, in Rust. It does not know Tauri.
- `src-tauri`: the window, which hands what the screens ask to `src/titan-tree`.
- `ui`: the screens, in React and TypeScript.

## Build and try it

On Ubuntu, install what [Tauri needs](https://v2.tauri.app/start/prerequisites/), with Rust, Node and `mpv`. Then:

```bash
npm ci
OROCHI_PLAYER_CONFIG="$(mktemp -d)" npm run app   # tries the app with settings of its own
```

## Checks

```bash
npm test                   # the screens
cargo test --workspace     # everything in Rust
bash release/check.sh      # release format checks
bash tools/brain/check.sh  # clean-copy and guard checks
```

After a change to a command, to what it is given or to what it answers, run `npm run calls`. It writes the core's real answers into `ui/src/calls.test-d.ts` and checks the list of commands in `ui/src/titan.ts` against them. A new command also needs its calls in `src-tauri/tests/app/calls.rs`.

Keep passwords, API keys, logs and your own settings out of Git.

## How a Version is made

1. A clean copy is made from `Orochi-Player-Dev` with `python3 -I tools/brain/cleancopy.py X.Y.Z` into `~/code/Orochi-Player` and searched with `tools/brain/cleansearch.py` and `tools/brain/plainwords.py`.
2. `.github/workflows/clean-copy-proof.yml` proves that exact Git tree on GitHub in `Orochi-Player-Dev` (`python3 -I tools/brain/copyproof.py ask --folder ~/code/Orochi-Player`) before anything reaches `OffbeatOrphan/Orochi-Player`.
3. Only the owner pushes to `OffbeatOrphan/Orochi-Player`, typing `ck-owner python3 -I ~/code/Orochi-Player-Dev/tools/brain/release.py open X.Y.Z` (and then `ship X.Y.Z` once GitHub's checks pass on the branch) in their own terminal window.
