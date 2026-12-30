# The player does not replace a video that breaks

Decided on 2026-12-30. When a video stops before its end, the player saves the place, closes `mpv` and says so. It does not fetch another copy. Going on to another copy mid-film was built, and taken out again on the owner's word.

**Why:** repairing a video belongs to Codename: Kaiju, which can later do it under the same address without the viewer noticing.

**What follows:**
- No retry, second address or setting for it in the player. The next press of Play asks for a new list and goes on from the saved place.
- The later repair needs no change here. Tried on 2026-12-30 with `mpv` 0.42.0: it waits through a silence or a closed connection and plays on at the right place, but one error answer ends the video.
- What Codename: Kaiju must keep to for that is in ticket 12.
