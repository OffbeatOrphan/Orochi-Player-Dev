# Developing Codename: Kaiju Player

How Codename: Kaiju Player is built, tested and checked, and how a Version is made.

## Checks

```bash
bash release/check.sh      # release format checks
bash tools/brain/check.sh  # clean-copy and guard checks
```

Keep passwords, API keys, logs and your own settings out of Git.

## How a Version is made

1. A clean copy is made from `Kaiju-Player_Linux` with `python3 -I tools/brain/cleancopy.py X.Y.Z` into `~/code/codename-kaiju-player` and searched with `tools/brain/cleansearch.py` and `tools/brain/plainwords.py`.
2. `.github/workflows/clean-copy-proof.yml` proves that exact Git tree on GitHub in `Kaiju-Player_Linux` (`python3 -I tools/brain/copyproof.py ask --folder ~/code/codename-kaiju-player`) before anything reaches `OffbeatOrphan/codename-kaiju-player`.
3. Only the owner pushes to `OffbeatOrphan/codename-kaiju-player`, typing `ck-owner python3 -I ~/code/Kaiju-Player_Linux/tools/brain/release.py open X.Y.Z` (and then `ship X.Y.Z` once GitHub's checks pass on the branch) in their own terminal window.
