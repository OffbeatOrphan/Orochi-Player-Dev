# Glossary

Shared terms for **Orochi Player**. Look up terms as you meet them (`docs/agents/domain.md`); user-facing screens and docs use only plain English or feature names listed in `tools/brain/plain-words.txt`.

**Orochi Player**
The native Linux desktop app (with Android TV and phone apps planned on the same core) that browses titles, tracks local watch progress, and plays streams from Codename: Kaiju in external `mpv`.

**Titan Tree**
The shared part of Orochi Player, written in Rust with no screens in it: the connection to Codename: Kaiju, search, library, choosing a source and watch progress. Every version of the app branches from it. An internal name: it never appears on a user's screen.

**Brain Tools**
The guards, checks and release tools in `tools/brain`, used to build the app and never shipped in it. Codename: Kaiju's own repo has a set of its own under the same name. Not part of **Titan Tree**.

**Clean copy**
The exact set of public app files extracted from a commit of `Orochi-Player-Dev` by `tools/brain/cleancopy.py` into `~/code/Orochi-Player`, stripped of internal tools, ADRs, agent briefs and notes, verified by `cleansearch.py` and `plainwords.py`, and proven on GitHub by `.github/workflows/clean-copy-proof.yml` before the owner pushes it to `OffbeatOrphan/Orochi-Player`.

**Pulse Hunt**
Codename: Kaiju's default first stream entry, which health-checks candidates and plays the first source with a pulse.
