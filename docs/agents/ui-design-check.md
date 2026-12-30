# UI design check

Before showing any screen to the owner, check it against the Fusion OS 26 visual rules in `~/code/Orochi-Player-Private-Notes/research/02-FUSION_APPLE_UI_DESIGN_RESEARCH.md`:

1. **Two-layer material rule:** Matte warm-charcoal canvas (`#131214`–`#181719`, never flat `#000000` or bluish slate); Liquid Glass (`backdrop-filter: blur(24px) saturate(180%)`) strictly capped at `<= 5` floating chrome elements and never applied to repeating poster cards.
2. **Artwork & clutter rule:** Raw TMDB backdrops + PostersPlus `/logo` on Hero/Details; raw TMDB stills on Continue Watching (so the bottom progress bar never collides with a baked-in info band); PostersPlus `/poster` on `2:3` shelves without duplicate CSS rating badges.
3. **Plain English:** Every user-visible label and error message uses plain English (checked by `tools/brain/plainwords.py`).
