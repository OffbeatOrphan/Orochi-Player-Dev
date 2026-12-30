# Builder brief

Read `CLAUDE.md`, `tools/brain/docs/rules.md`, `GLOSSARY.md`, `docs/adr/README.md` (what is settled), and `docs/agents/testing.md` first.

1. Work in your assigned branch/worktree on **one ticket only**. Keep `<name>-progress.md` beside your report in `~/code/Orochi-Player-Private-Notes/`, updated after each slice.
2. Drive changes test-first (`/tdd`): one failing test reaching the real caller, minimal green implementation, clean refactor.
3. Run fast local checks (`python3 -I tools/brain/fast_guard.py` and targeted unit tests) before committing. Never force-push, never leave mutation-testing or WIP commits, and never quote the owner in code, commits, PRs or tickets.
4. Push your branch, open or update its draft PR to `main` in `OffbeatOrphan/Orochi-Player-Dev`, and end your report with `DONE <branch> <sha>`. Start no background watcher yourself.
