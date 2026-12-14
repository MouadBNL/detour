# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- **`GLOSSARY.md`** at the repo root (when present).
- **`docs/adr/`**: read ADRs that touch the area you're about to work in.
- **`docs/briefs/`**: read any problem brief tagged or linked for the current work.

If `GLOSSARY.md` doesn't exist yet, **proceed silently**. Don't flag its absence; don't suggest creating it upfront. The `/domain-modeling` skill (reached via `/grill-with-docs` and `/improve-codebase-architecture`) creates it lazily when terms or decisions actually get resolved.

## File structure

Single-context repo:

```text
/
├── GLOSSARY.md                (created lazily by /domain-modeling)
├── BRIEF.md                   (product spec & UX rules)
├── docs/
│   ├── adr/
│   │   ├── 0001-wxt-vite-plus-spike.md
│   │   ├── 0002-cross-browser-mv3-spike.md
│   │   └── 0003-auth-pairing-openrouter-spike.md
│   ├── briefs/                (created lazily by /problem-brief)
│   └── *.md                   (architecture, conventions, backend, react, errors, testing)
├── apps/
└── packages/
```

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `GLOSSARY.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts ADR-0002 (cross-browser MV3 spike), but worth reopening because…_

## Respect problem brief promises

When working from a tagged or linked brief in `docs/briefs/`, treat its **User Promises** as hard constraints and its listed **assumptions** as open hypotheses. If a technical obstacle can only be bypassed by trading away a promise—or contradicts a listed assumption—pause affected work and surface the trade-off to the user before implementing a workaround:

> _Wall on `docs/briefs/<slug>.md` (P1): <what reality forced>. The simpler workaround (<X>) trades away <user pain>. Options: (1) preserve the promise via <Y>, (2) revisit the brief._
