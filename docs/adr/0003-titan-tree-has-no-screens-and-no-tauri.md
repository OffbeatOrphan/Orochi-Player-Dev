# Titan Tree has no screens and no Tauri in it

Decided on 2026-12-30. Everything without a screen is in `src/titan-tree`, which does not know Tauri. `src-tauri` only hands on what the screens ask and what comes back.

**Why:** the apps planned for Android TV, phones and tablets will use the same core with screens and a video player of their own.

**What follows:**
- Fetching, reading, sorting and saving happen in Titan Tree; the screens only draw. A command in `src-tauri` with logic of its own is in the wrong place.
- Nothing is prepared for Android's video player: no shared interface over `mpv` and a player that does not exist here. Its form is chosen when the second player is real, as a guess now would likely be wrong and is code to carry until then.
