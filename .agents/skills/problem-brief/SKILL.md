---
name: problem-brief
description: Frame a vague idea around user pain, non-goals, user promises, and one next slice to grill—or revise a brief after a slice ships.
disable-model-invocation: true
---

A **problem brief** in `docs/briefs/<slug>.md` anchors _why_ an initiative exists and _what_ user pain it relieves, so downstream `/grill-with-docs` and `/to-spec` sessions slice and build it sequentially without trading user pain for technical simplicity.

Keep the brief to one screen (~30–60 lines). Use `GLOSSARY.md` vocabulary when present. Describe every pain, promise, and slice strictly in observable user experience—what the user sees, feels, and does—and park technical questions for downstream `/grill-with-docs`.

Call the Skill tool with `"grilling"` to run the interview, with two bounds:

- **Pain comes from the user's account.** Ask for concrete **episodes** (the last time it happened, what they did, what it cost them) in their own words before proposing options. Reserve `grilling`'s recommended-answer rounds for sorting root cause, skipping, promises, and the next slice.
- **Close speculative branches early.** When a branch belongs to a future slice or needs real usage to settle, capture it as an **assumption** or a one-line later idea so the frontier closes cleanly.

## Leading concepts

- **Root cause**: the underlying source of pain rather than a surface symptom.
- **Promise**: a non-negotiable user-facing truth (3–5 max) that stays true even if the entire solution changes, each tracing back to the pain it protects.
- **Slice**: the single next concrete user-facing increment to take into `/grill-with-docs`, chosen to relieve real pain and test the riskiest **assumption** rather than what is easiest to build.

## Create a brief (new idea)

1. **Align on the problem.** Read `GLOSSARY.md` and `BRIEF.md` if relevant. Grill for concrete **episodes**, **root cause**, why it matters (including qualitative goals), what we are **skipping** (and why), and 3–5 **promises**. Mark unverified beliefs as conjecture.
   - _Gate_: stop here until every pain claim traces to an episode (or is marked conjecture), promises trace to the pain, and the user confirms the problem framing.
   - _Exits_: if the pain is too weak, concluding "skip it" is a valid outcome. If the scope is already clear and fits one spec, stop and hand off straight to `/grill-with-docs`.
2. **Choose the direction and one next slice.** Sketch a 2–3 sentence direction, then grill to pick the single **next slice** (what the user can do after it, and the key **assumptions** it tests). List later ideas as one-line uncommitted entries.
   - _Gate_: user confirms the direction, next slice, and assumptions.
3. **Write and stop.** Read [`TEMPLATE.md`](TEMPLATE.md) and write `docs/briefs/<slug>.md`. Stop cleanly so Slice 1 starts in a fresh `/grill-with-docs` session tagged with the brief.

## Revise a brief (after a slice ships or hits a wall)

When invoked on an existing `docs/briefs/<slug>.md`:

1. **Capture reality.** Read the brief and ask what actually happened in real use—or what wall a downstream session hit against a **promise** or **assumption**.
2. **Update the brief.** Append a one-line entry under `## Learned`, update affected assumptions, confirm any change to **Problem** or **Promises** explicitly with the user, and promote or revise the single **Next slice** (or mark the initiative done / parked).
3. **Stop** once the user confirms the updated brief, ready for the next `/grill-with-docs` session.
