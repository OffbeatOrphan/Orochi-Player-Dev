# Places are saved on the computer first

Decided on 2026-12-30. Where the viewer stopped is always saved on the computer. Later it is also passed to Codename: Kaiju in the background, at the same moments. When two screens differ, the newest place wins.

**Why:** saving must always work and never hold up a page or a video, and one day another screen should go on where this one stopped.

**What follows:**
- No page or video ever waits for a place to be sent. A send that fails is dropped, as the next one carries a newer place; only the last one is sent again.
- A place is kept in a form that means the same on another screen: TMDB's number, movie or series, season and episode, the place, the length, and when it was saved.
- Passing it on is not built, and nothing is added for it before Codename: Kaiju can take it.
