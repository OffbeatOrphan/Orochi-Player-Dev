# Words and decisions

Before you change code or name something:

- **`GLOSSARY.md`**: look up the words you meet (`grep -A2 -i '^\*\*<word>' GLOSSARY.md`) and use them as defined, in code, tests, tickets and reports. A word that is missing is a gap to tell your lead, not one to fill with a word of your own.
- **`docs/adr/README.md`**: one line for each settled decision. Read the ones your work touches.

When your work goes against a decision, stop and say so, with the reason it may be worth reopening. Never undo it silently.

## Writing a decision down

Only what is settled, hard to see in the code, and likely to be undone by mistake. About 10 lines in `docs/adr/NNNN-<what-was-decided>.md` with the next free number: what was decided and when, why, what follows. Add its line to `docs/adr/README.md`. A decision that changes gets a new record, and the old one is deleted. Never quote the owner, and never name a record's number in the app's own files (`review-standards.md`, "Clean-copy hygiene").
