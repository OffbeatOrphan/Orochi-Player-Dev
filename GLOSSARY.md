# Glossary

Shared terms for **Codename: Kaiju Player**. Look up terms as you meet them (`docs/agents/domain.md`); user-facing screens and docs use only plain English or feature names listed in `tools/brain/plain-words.txt`.

**Codename: Kaiju Player**
The native Linux desktop app that browses titles, tracks local watch progress, and plays streams from Codename: Kaiju in external `mpv`.

**Clean copy**
The exact set of public app files extracted from a commit of `Kaiju-Player_Linux` by `tools/brain/cleancopy.py` into `~/code/codename-kaiju-player`, stripped of internal tools, ADRs, agent briefs and notes, verified by `cleansearch.py` and `plainwords.py`, and proven on GitHub by `.github/workflows/clean-copy-proof.yml` before the owner pushes it to `OffbeatOrphan/codename-kaiju-player`.

**Pulse Hunt**
Codename: Kaiju's default first stream entry, which health-checks candidates and plays the first source with a pulse.
