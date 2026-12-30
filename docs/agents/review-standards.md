# Review standards

Core rule for reviewing a change (`tools/brain/docs/rules.md`, "A test reaches the caller"):

## A test reaches the code that uses the change

Why: a test that pins only a new helper still passes when the caller never uses it. Every test must go through the real caller or IPC seam that invokes the change.

## Clean-copy hygiene

Why: `OffbeatOrphan/Orochi-Player` receives clean copies extracted by `tools/brain/cleancopy.py`. App files (`APP` in `cleancopy.py`) must never contain internal repo names (`Orochi-Player-Dev`, `Orochi-Player-Private-Notes`, `Kaiju-Player`), ticket numbers (`#123`), ADR numbers (`ADR 0001`), owner quotes, or non-UTC timezone offsets.
