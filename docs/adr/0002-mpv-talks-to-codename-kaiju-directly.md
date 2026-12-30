# `mpv` talks to Codename: Kaiju directly

Decided on 2026-12-30. The player finds the video's address and hands it to `mpv`, which fetches the video from Codename: Kaiju itself. No server or relay of ours stands in between.

**Why:** Codename: Kaiju already serves the video, jumps included. A relay would be a second one to build and keep right, and one more place where a film can slow down or stop.

**What follows:**
- Once a video plays, the player knows only what `mpv` tells it: the time, the length, a pause, an end.
- A slow jump or a pause in the stream is looked for in `mpv` or Codename: Kaiju first.
- What the player checks about an address, it checks before handing it over.
