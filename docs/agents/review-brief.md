# Review brief

Run Matt Pocock's two-axis `code-review` skill (`~/.agents/skills/code-review/SKILL.md`) with two fresh subagents (Standards + Spec):

1. **Standards axis:** Check against `CLAUDE.md`, `tools/brain/docs/rules.md`, `docs/agents/review-standards.md`, `GLOSSARY.md`, `docs/adr/`, and `python3 -I tools/brain/fast_guard.py` (clean-copy safety, plain English in user-facing text, tests reaching the caller, no owner quotes or secrets).
2. **Spec axis:** Check every requirement and edge case of the originating ticket/spec in `OffbeatOrphan/Orochi-Player-Dev`.
3. For any UI change the owner will look at, also check `docs/agents/ui-design-check.md`.
4. Save review reports in `~/code/Orochi-Player-Private-Notes/reviews/`.
