# `mpv` keeps the viewer's own settings and scripts

Decided on 2026-12-30. `mpv` starts with the viewer's own settings, scripts and keys, as if they had opened it themselves.

**Why:** they have set up their picture, sound and controls there. A bare `mpv` would play worse and feel foreign.

**What follows:**
- Never start it with `--no-config`, `--load-scripts=no` or the like, also when a review proposes it as the safer way.
- We set only what the app cannot do without: the full-screen window, the place (kept by us, not by `mpv`), and keeping the video's address off the screen and out of other programs' hands. Each is an option or key of its own in `src/titan-tree/src/mpv.rs`.
- A viewer's setting or script can change what `mpv` reports, so the code must not count on a bare one. Only tests may use a bare `mpv`.
