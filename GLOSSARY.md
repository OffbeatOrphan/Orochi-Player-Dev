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

**Place**
Where the viewer stopped in a title. In the player: what is saved while a video plays, and where Resume starts. At the Hub: the same Place, once the player passes it on.

**Watched**
The last 5% of a title was reached: what is left is the credits. In the player: the title has no Place any more, and a series goes on to its next episode. At the Hub: the same, once the player passes it on.

**Flatline**
A video that was playing stops before the last 5%, whatever the reason; the viewer closing it is none. It says what happened, not why. In the player: the Place is kept, and the viewer reads that the video stopped working. At the Hub: a stream that ended in the middle of a title. It never counts as Watched and never erases a Place.

**Fail**
No video, or one far too short to be the title. The Hub's word, where fails are counted in its checks. In the player: too short is under three quarters of the length known before, and the viewer reads why nothing plays. It never counts as Watched and never changes a Place.

**Field Notes**
The log that tells later what happened. In the player: one line for each movie or episode played and for each problem, with what led to it when it went wrong (`field_notes.rs`). It is always on, stays on this computer and holds no address or key. At the Hub: its detailed log, the one with names in it, which the Status page switches on.

**Pulse Hunt**
Codename: Kaiju's default first stream entry, which health-checks candidates and plays the first source with a pulse.

**Rate limits**
The numbers someone sets for one indexer so that it is not asked too much: how many requests at once and in a minute, and how many searches and downloads in a day. At the Hub: a section in each indexer's Edit, empty until filled in. In the player: nothing yet, as the player asks no indexer; it uses the word only for these numbers of the Hub.

**Cooldown**
The time an indexer is left alone after it refused because it was asked too much, or because its day is used up. At the Hub: it begins and ends by itself. In the player: only the reason why a list may be shorter for a while.

**Resting**
What an indexer in a Cooldown is called on a page, with the reason and the time left. At the Hub: the Indexers page. In the player: the same word wherever it shows an indexer's state. Never "paused", which is said of a video.

**Key refused**
What an indexer is called that turned down its key or account. It is not asked again until the key is changed or someone clicks Retry. At the Hub: the Indexers page. In the player: the same word wherever it shows an indexer's state.

**Survey**
A switch of the Hub, off by default, that limits what the indexers are asked: one indexer and one search at a time, stopping at the first sure source, and nothing plays or downloads. At the Hub: the Indexers page. In the player: no switch of its own; while it is on, a press of play leads to the Hub's short video that says so.
