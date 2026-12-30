# UI design check

The look is a placeholder for now: working comes first, so check these and polish nothing.

1. **Colour and glass:** the page is warm charcoal (`--canvas` in `ui/src/styles.css`), never pure black. At most 5 blurred glass elements at once, and never on posters or other repeated cards.
2. **Pictures:** straight from TMDB, their addresses made only in `src/titan-tree/src/tmdb.rs`. Asked for at the size shown, loaded lazily, their space reserved so that nothing jumps. A title without a logo shows its name in bold.
3. **Nothing twice:** a year or a score stands once on a page.
4. **Movement:** animate only `transform` and `opacity`.
5. **Plain English:** in every label and message, also those from the Rust code. `tools/brain/plainwords.py` finds only our own glossary words; the rest is read by eye.
