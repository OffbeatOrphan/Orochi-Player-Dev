# The facts page before a grilling

Before a grilling with the owner, one helper gathers the facts on one page, so the session that asks the questions stays small.

## For the lead

1. Save the owner's words in the grilling's file, `~/code/Orochi-Player-Private-Notes/grill-<slug>.md`, then start one read-only helper before you read code, logs or tickets yourself, with the brief:
   `Follow docs/agents/facts-brief.md. The grilling: ~/code/Orochi-Player-Private-Notes/grill-<slug>.md. Report: ~/code/Orochi-Player-Private-Notes/facts-<slug>.md. Its last line is DONE facts.`
2. Wait for the helper to finish, and tell the owner the questions come after it.
3. Read the page whole, once (`~/code/Orochi-Player-Private-Notes/facts-<slug>.md`).

## For the helper

You only read: change no code, ticket or note but your page and `<report>-progress.md` beside it. Start no other agents.

- Read the grilling's file first, then whatever answers it: the code, the tickets with their comments, `tools/brain/docs/rules.md` and `docs/adr/` for what the owner has decided already, and the notes in `~/code/Orochi-Player-Private-Notes/`.
- **The page is at most 60 lines.** Open with a summary of at most 15 lines above any `##` heading: what is true today, and what the owner has to decide. Then `## Facts`, `## Decided already`, `## To decide`, and `## Not known`.
- Its last line, with nothing after it: `DONE facts`.
