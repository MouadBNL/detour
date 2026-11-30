# ADR 0004: The decision engine runs on the client behind a context-level model port

- **Status:** Accepted
- **Date:** 2026-11-30

`packages/decision` is a pure, hexagonal engine: it takes a decision context (site, reason,
requested minutes, local time, today's attempts, recent reasons, the user's own rules) and returns
a **Decision**, owning the schemas, the user's rules, the prompt builder, the model-answer check and
the fallback. It knows nothing about accounts, the **Starter allowance**, money, providers, HTTP or
storage. It runs in the extension, which owns the data and builds the context from the local event
log. The only way out of the engine is one driven port, `askModel(modelInput) →
Result<ModelAnswer, ModelError>`, implemented by adapters outside the package (BYOK OpenRouter in
the extension, the managed API client, later direct provider SDKs). Adapters enforce timeouts and
return tagged errors; the engine turns any `ModelError` into the fallback **Decision**.

The port takes the bounded, structured model input, never prompt text. Each adapter builds the
prompt with the engine's exported builder; the managed adapter sends only the structured input, and
`apps/api` builds the prompt server-side with the same builder and calls the model with its own key.

## Considered Options

- **Prompt-level port (`complete(prompt)`).** Simpler adapters, but the managed adapter would send a
  finished prompt to the API, turning it into a general LLM proxy that any `dtr_...` token holder
  could spend the allowance through.
- **Server-enforced user rules.** The server never stores history (privacy contract in `BRIEF.md`),
  so it cannot check a daily limit or attempt counts, and the client controls its own data anyway.

## Consequences

- `apps/api` is a metered model service: it enforces only its own limits (accounts, **Starter
  allowance**, decisions per day, response size) and never sees or enforces the user's rules. A
  tampered client can bypass its own rules but not the allowance.
- Context fields the client sends (e.g. today's attempts) are prompt input on the server, not
  facts it trusts.
