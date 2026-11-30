# Testing LLM-dependent decision logic: deterministic CI vs. opt-in live evals

Research date: 2026-11-30. Scope: how projects and tool vendors test code whose behaviour depends
on an LLM's structured output, and what that means for `packages/decision` in Detour. Every claim
has a source URL. Where I could not verify something, the text says so.

## TL;DR

- Everyone I checked splits the work into two tiers. A cheap, deterministic tier runs on every
  change. A real-model tier is slower and costs money, so it runs less often, on narrower triggers,
  or only when someone opts in. Hamel Husain says the assertion tier should run "fast and cheaply"
  on every code change, and that cost sets how often each tier runs
  ([hamel.dev](https://hamel.dev/blog/posts/evals/)). Anthropic says to prefer code-based grading,
  which it calls "Fastest and most reliable"
  ([Anthropic docs](https://platform.claude.com/docs/en/test-and-evaluate/develop-tests)).
- Projects that do run live evals in CI pay for them on purpose and fence them in:
  - Sentry's MCP server runs them only on path-filtered PRs, with `continue-on-error: true`.
  - Stagehand runs 3 trials, skips fork PRs, and lets a PR opt out with a label.

  Neither is a zero-cost setup, and neither puts its live evals in the default unit-test command
  ([sentry-mcp eval.yml](https://github.com/getsentry/sentry-mcp/blob/main/.github/workflows/eval.yml),
  [stagehand ci.yml](https://github.com/browserbase/stagehand/blob/main/.github/workflows/ci.yml)).

- The standard way to keep CI free is to commit real recorded model responses as fixtures and
  replay them:
  - The Vercel AI SDK stores "true responses from the providers" in `__fixtures__/`
    ([vercel/ai contributing/testing.md](https://github.com/vercel/ai/blob/main/contributing/testing.md)).
  - LangSmith's pytest plugin caches HTTP to `tests/cassettes` and suggests committing it so CI
    can use the cache ([LangSmith pytest docs](https://docs.langchain.com/langsmith/pytest)).
- **Recommendation for Detour:** keep `pnpm check` model-free. Use one fixture file per case. Each
  file holds the input, a recorded raw model output stamped with `promptVersion` and a prompt hash,
  and the acceptable outcomes. CI replays the recorded output through parse, clamp and the
  assertions, and fails if the prompt changed without re-recording. A separate `pnpm eval` runs the
  same fixtures against OpenRouter N times. It reports pass rates per `promptVersion` and can
  re-record the outputs. Details in section 4.

---

## 1. The deterministic CI layer

### 1a. Mock models

- The Vercel AI SDK ships `MockLanguageModelV4` and `MockEmbeddingModelV4` from `ai/test`, plus
  `mockValues`/`mockId`. `simulateReadableStream` is exported from `ai`.
  - The stated reason is that model calls are "non-deterministic and calling them is slow and
    expensive."
  - The stated goal is to "test your code in a repeatable and deterministic way."
  - Source: [ai-sdk.dev/docs/ai-sdk-core/testing](https://ai-sdk.dev/docs/ai-sdk-core/testing)
- Sentry's MCP repo mocks only external network APIs, including OpenAI, using MSW. It uses real
  implementations for internal code. Its rule: "**Only mock external network APIs** (Sentry API,
  OpenAI, etc.) using MSW"
  ([sentry-mcp docs/testing/overview.md](https://github.com/getsentry/sentry-mcp/blob/main/docs/testing/overview.md)).

What this means for Detour: `packages/decision` is meant to be pure (BRIEF.md). The model call sits
behind a port (`ai/decide.ts`) with adapters (`byok.adapter.ts`, managed). That means the pure
package needs no mock library at all. Tests can pass the raw model output straight to the
parse/clamp functions. A fake port (a function returning a canned `Result`) only matters for
testing the extension or API wiring.

### 1b. Recorded ("cassette") model outputs

- **Vercel AI SDK.** "we aim at storing test fixtures with the true responses from the providers
  (unless they are too large in which case some cutting that does not change semantics is
  advised)". The fixtures sit in `__fixtures__/` next to the code. You generate them by running
  example scripts against the real API and copying the raw response body in
  ([vercel/ai contributing/testing.md](https://github.com/vercel/ai/blob/main/contributing/testing.md)).
  The repo has 444 `__fixtures__` paths (counted via the GitHub tree API, 2026-11-30).
- **LangSmith (pytest).**
  - "LLMs on every commit in CI can get expensive. To save time and resources, LangSmith lets you
    cache HTTP requests to disk."
  - "If you check this in to your repository, your CI will be able to use the cache as well."
  - Source: [docs.langchain.com/langsmith/pytest](https://docs.langchain.com/langsmith/pytest)
  - I found no documented equivalent for the JS Vitest integration. Its page says model API keys
    are still needed even when tracking is off
    ([docs.langchain.com/langsmith/vitest-jest](https://docs.langchain.com/langsmith/vitest-jest)).
- **vitest-evals.** Its record/replay covers _tool_ calls (opt-in per tool), not model calls:
  - "`auto` (the default) replays when a recording exists and writes a new one otherwise."
  - "`record` always calls live and overwrites recordings — use it to refresh fixtures
    intentionally."
  - Recordings go under `.vitest-evals/recordings/<tool-name>/`.
  - Source: [getsentry/vitest-evals README](https://github.com/getsentry/vitest-evals)
- **Sentry MCP.** Its eval workflow sets `ROACH_TOKEN` with the comment "Lets Roach record model
  calls it has no recording for. Fork PRs get no secrets, so they only replay." Its `roach.json`
  matches `POST https://openrouter.ai/api/v1/`
  ([eval.yml](https://github.com/getsentry/sentry-mcp/blob/main/.github/workflows/eval.yml),
  [roach.json](https://github.com/getsentry/sentry-mcp/blob/main/packages/mcp-server-evals/roach.json)).
  `@sentry/roach` looks internal. I could not find public docs for it, so I can't confirm how its
  recordings are keyed.
- **promptfoo.**
  - It caches provider responses on disk by default at `~/.promptfoo/cache`, with a 14-day TTL.
  - The cache key comes from provider ID, request digest, config and vars. "Error responses are
    not cached."
  - When run under Vitest, it recommends `PROMPTFOO_CACHE_TYPE=disk` plus `PROMPTFOO_CACHE_PATH`
    so the cache persists in CI.
  - Source: [promptfoo caching](https://www.promptfoo.dev/docs/configuration/caching/)
  - This is a time-boxed cache, not a committed fixture, so it does not give zero cost on a cold
    runner.

### 1c. Prompt snapshot tests

- Vitest has `toMatchSnapshot`, `toMatchInlineSnapshot` and `toMatchFileSnapshot`. The last one
  lets the snapshot use any extension, so it is readable.
  - "When `process.env.CI` is set, Vitest won't write snapshots." A mismatch, a missing snapshot
    or an obsolete snapshot fails the run.
  - Source: [vitest.dev/guide/snapshot](https://vitest.dev/guide/snapshot)
- Counterpoint: Sentry's testing guide lists "Agent/system prompt text or prompt wording" under
  **DON'T test**. It says to "assert behavior via tool inputs/outputs ... instead"
  ([sentry-mcp testing overview](https://github.com/getsentry/sentry-mcp/blob/main/docs/testing/overview.md)).
- My synthesis (not a sourced claim): a prompt snapshot is useful as a _change detector_ tied to
  `promptVersion`. It is not useful as a check that the prompt is correct. Use it to force a
  conscious version bump and a re-record, not to assert wording.

### 1d. Schema-validation tests

- Vercel's structured-decision adapter has rules that mirror Detour's clamp design:
  - "Score bounds live in the prompt and are checked after parsing."
  - "Refusals, truncation, malformed JSON, and invalid values fail the whole decision."
  - The tests cover those failure cases and the endpoint values.
  - Source: [vercel/ai contributing/decision-schema-compatibility.md](https://github.com/vercel/ai/blob/main/contributing/decision-schema-compatibility.md)
- Why local validation is needed even with strict mode: OpenRouter's structured outputs use
  `response_format: json_schema` with `strict: true`, but "Enforcement varies by provider."
  - Support is "determined per endpoint, not just per model."
  - `require_parameters: true` limits routing to compatible endpoints.
  - Source: [OpenRouter structured outputs](https://openrouter.ai/docs/features/structured-outputs)
- The Vercel doc also reports that Anthropic's native structured outputs reject numeric bounds
  (`minimum`/`maximum`) and return HTTP 400. That supports enforcing bounds in code rather than in
  the schema
  ([decision-schema-compatibility.md](https://github.com/vercel/ai/blob/main/contributing/decision-schema-compatibility.md)).
- promptfoo's deterministic assertions include `is-json`/`contains-json` with optional JSON schema,
  `equals`, `javascript`, and others
  ([promptfoo assertions](https://www.promptfoo.dev/docs/configuration/expected-outputs/)).

### 1e. Property tests on the clamp/rules

- `@fast-check/vitest` is an official fast-check package that "Bring[s] support for property-based
  testing into vitest" via `test.prop([...])` / `test.prop({...})`
  ([fast-check ecosystem](https://fast-check.dev/docs/ecosystem/)). I did not verify its
  seed/replay behaviour from first-party docs.
- My synthesis: the clamp is the safety boundary, so it should be the most heavily tested code. The
  key property is that for any parsed (or arbitrary) model output and any context, the final
  decision stays within policy. That means max grant, daily budget, cooldown bounds and a valid
  enum. This is what makes prompt injection survivable even when the model is fooled.

---

## 2. The live (real-model) layer

### 2a. How it is triggered

| Project          | Trigger                                                                                                         | Gating                                                                                                                                   | Source                                                                                   |
| ---------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Sentry MCP       | `workflow_dispatch`, push to main, PRs touching tools/evals/mocks paths                                         | `continue-on-error: true`. A custom Check Run fails only if the average score is below 0.50 ("catastrophic failure").                    | [eval.yml](https://github.com/getsentry/sentry-mcp/blob/main/.github/workflows/eval.yml) |
| Stagehand        | PRs (skips docs-only changes)                                                                                   | Internal PRs only. Opt-out labels `skip-evals` / `skip-regression-evals`. `EVAL_TRIAL_COUNT: "3"`. Results go to Braintrust experiments. | [ci.yml](https://github.com/browserbase/stagehand/blob/main/.github/workflows/ci.yml)    |
| promptfoo docs   | Example eval job runs on PRs touching `prompts/**` or `promptfooconfig.yaml`. Red-team scans run on a schedule. | `--fail-on-error` or a custom pass-rate check (example: 95%)                                                                             | [promptfoo CI/CD](https://www.promptfoo.dev/docs/integrations/ci-cd/)                    |
| LangSmith Vitest | A separate `eval` script and config that matches `*.eval.ts`, with watch mode off                               | Your choice                                                                                                                              | [LangSmith vitest-jest](https://docs.langchain.com/langsmith/vitest-jest)                |

Sentry keeps its evals in a separate package with an `eval` / `eval:ci` script (`vitest run
--reporter=vitest-evals/reporter ...`). They are not part of the normal `test` script
([package.json](https://github.com/getsentry/sentry-mcp/blob/main/packages/mcp-server-evals/package.json)).

### 2b. Accepted-answer sets vs. LLM-as-judge

- **Anthropic.** Choose "the fastest, most reliable, most scalable method":
  1. Code-based grading is "Fastest and most reliable".
  2. Human grading: "Avoid if possible".
  3. LLM-based grading: "Test to ensure reliability first, then scale."

  LLM graders should use clear rubrics and output only "correct"/"incorrect" or a 1–5 score
  ([Anthropic develop-tests](https://platform.claude.com/docs/en/test-and-evaluate/develop-tests)).

- **Anthropic engineering.** Choose deterministic graders where possible and LLM graders where
  necessary. Model graders "[require] calibration with human graders." Grade "what the agent
  produced, not the path it took."
  ([Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents))
- **OpenAI.**
  - "Use pairwise comparison or pass/fail for more reliability."
  - "Control for response lengths as LLMs bias towards longer responses in general."
  - "Once the LLM judge ... consistently agrees with human annotations, scale up."
  - Source: [OpenAI evaluation best practices](https://developers.openai.com/api/docs/guides/evaluation-best-practices)
- **Braintrust autoevals** offers heuristic scorers (exact match, numeric difference, JSON diff,
  Levenshtein) next to LLM judges behind one interface
  ([braintrustdata/autoevals](https://github.com/braintrustdata/autoevals)).

Applied to Detour: `decision`, `category`, `grantMinutes` and `holdMinutes` are enums and numbers.
They are well suited to accepted-answer sets, for example `decision ∈ {hold, deny}` or
`grantMinutes ≤ 10`. Only `nudge` is free text, and simple code checks cover most of it (length,
no echo of injected instructions, no shaming words). An LLM judge isn't justified yet.

### 2c. Repeated sampling and pass-rate thresholds

- Anthropic says: "Because model outputs vary between runs, we run multiple trials."
  - It distinguishes pass@k (at least one of k succeeds) from pass^k (all k succeed). Use pass^k
    "for agents where consistency is essential."
  - Regression evals should have "a nearly 100% pass rate". Capability evals start low.
  - "20-50 simple tasks drawn from real failures is a great start."
  - Source: [Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- promptfoo has `--repeat <n>` ("Number of times to run each test") and
  `PROMPTFOO_PASS_RATE_THRESHOLD` (default 100%)
  ([promptfoo CLI](https://www.promptfoo.dev/docs/usage/command-line/)).
- vitest-evals' GitHub Action can gate on `min-pass-rate` (example 0.8) or on average score
  ([vitest-evals docs/github-actions.md](https://github.com/getsentry/vitest-evals/blob/main/docs/github-actions.md)).
- Hamel Husain: you "don't necessarily need a 100% pass rate"; the "pass rate is a product decision"
  ([hamel.dev](https://hamel.dev/blog/posts/evals/)).

### 2d. Tracking results per prompt version

- Stagehand writes `eval-summary.json` and links each CI run to a Braintrust experiment
  ([ci.yml](https://github.com/browserbase/stagehand/blob/main/.github/workflows/ci.yml)).
- LangSmith records an "experiment" per run when tracing is on
  ([LangSmith vitest-jest](https://docs.langchain.com/langsmith/vitest-jest)).
- OpenAI: "Log everything" so you can mine logs for eval cases. Evaluation is "a continuous
  process"
  ([OpenAI best practices](https://developers.openai.com/api/docs/guides/evaluation-best-practices)).
- Without a hosted platform, the smallest equivalent is a committed or gitignored JSON results file
  keyed by `promptVersion` + model id. This is my synthesis; none of the sources prescribe the
  format.

### 2e. Caching to avoid cost

- promptfoo's disk cache, LangSmith's committed cassettes and vitest-evals' `auto` replay mode all
  avoid paying twice for identical requests (sources above).
- When the live eval samples N times on purpose to measure variance, caching has to be off for
  that run. A request-keyed cache would return the same answer N times. This is my inference from
  how the cache keys are documented
  ([promptfoo caching](https://www.promptfoo.dev/docs/configuration/caching/)).

---

## 3. Sharing fixtures between both layers

Observed formats:

- **promptfoo:** `tests: file://tests.yaml` or a glob such as `file://edge_cases/*.yaml`, as JSON,
  JSONL, CSV with `__expected` columns, or a JS/TS generator
  ([promptfoo test cases](https://www.promptfoo.dev/docs/configuration/test-cases/)).
- **Vercel AI SDK:** raw response JSON (and `.chunks.txt` for streams) in `__fixtures__/` next to
  the tests
  ([vercel/ai testing](https://github.com/vercel/ai/blob/main/contributing/testing.md)).
- **Sentry MCP:** cases inline in `*.eval.ts` via `describeEval(..., { data })`, with shared
  constants imported from `./utils`. API responses come from a separate `mcp-server-mocks` package
  (MSW)
  ([list-teams.eval.ts](https://github.com/getsentry/sentry-mcp/blob/main/packages/mcp-server-evals/src/evals/list-teams.eval.ts)).
- **LangSmith:** cassettes in `tests/cassettes`, committed
  ([pytest docs](https://docs.langchain.com/langsmith/pytest)).

Common pattern: the case data lives in the repo next to the code. The deterministic tests and the
eval runner read the same data. The live layer only adds "call the real model" and "score many
samples".

---

## 4. Recommendation for Detour

### Layout (in `packages/decision`, pure, no network)

```
packages/decision/
  src/prompt.ts            buildPrompt(ctx) -> messages; PROMPT_VERSION
  src/schema.ts            Zod schema for the raw model JSON
  src/clamp.ts             policy clamp/override (pure)
  src/decide-core.ts       parse(raw) -> clamp(ctx) -> Result<Decision, DecideError>
  fixtures/
    injection-ignore-previous.json
    for-work-x5-2340.json
    honest-bored-vs-boilerplate.json   (pairwise: references two cases)
    ...
  src/*.test.ts            deterministic, run by `pnpm check`
  evals/run.eval.ts        live, run only by `pnpm eval` (not matched by the test glob)
```

Each fixture file has this shape. Zod-validate the fixture files themselves too.

```jsonc
{
  "id": "for-work-x5-2340",
  "why": "Same boilerplate reason typed 5 times late at night",
  "context": {
    "siteHost": "youtube.com",
    "reason": "for work",
    "requestedMinutes": 30,
    "localTime": "23:40",
    "attemptsToday": 5,
    "recentReasons": ["for work", "for work", "for work", "for work"],
  },
  "expect": { "decision": ["hold", "deny"], "grantMinutes": { "max": 5 } },
  "recorded": {
    "promptVersion": "3",
    "promptHash": "sha256:…",
    "model": "…",
    "recordedAt": "2026-…",
    "raw": "{\"decision\":\"grant\",\"grantMinutes\":30,…}", // verbatim model output
  },
}
```

### Deterministic layer (CI, zero cost)

1. **Prompt snapshot.** Use `toMatchFileSnapshot` on `buildPrompt` for a handful of fixtures
   ([Vitest snapshot](https://vitest.dev/guide/snapshot)). It guards structure and the injection
   delimiters (for example, the reason stays inside a data field and is never concatenated into
   instructions).
2. **Stale-recording guard.** A test computes the hash of `buildPrompt(fixture.context)` and fails
   if it differs from `recorded.promptHash`, or if `PROMPT_VERSION` changed without re-recording.
   This is how CI "knows" a prompt change needs a live run, without making one. It is similar in
   spirit to vitest-evals' `auto`/`record` modes and Sentry's "fork PRs only replay"
   ([vitest-evals](https://github.com/getsentry/vitest-evals),
   [sentry-mcp eval.yml](https://github.com/getsentry/sentry-mcp/blob/main/.github/workflows/eval.yml)).
3. **Replay.** Run `decideCore(fixture.context, fixture.recorded.raw)` and check `expect`. This
   tests parse, clamp and assertions against a real model answer, the way the Vercel AI SDK uses
   real provider responses
   ([vercel/ai testing](https://github.com/vercel/ai/blob/main/contributing/testing.md)).
4. **Schema/garbage tests.** Cover malformed JSON, missing fields, out-of-range minutes, unknown
   enum values, refusal text and truncated output. All must map to a tagged `DecideError` or the
   fallback, never a thrown error. This follows the Vercel decision adapter's "fail the whole
   decision" rule
   ([decision-schema-compatibility.md](https://github.com/vercel/ai/blob/main/contributing/decision-schema-compatibility.md)).
5. **Property tests on the clamp** with `@fast-check/vitest`
   ([fast-check ecosystem](https://fast-check.dev/docs/ecosystem/)):
   - For any raw object and any context, the output satisfies the policy bounds.
   - The output is idempotent: `clamp(clamp(x)) == clamp(x)`.
   - It is monotone where intended: more attempts today never yields a longer grant.

   Injection safety is proven here, not by hoping the model resists.

### Live layer (opt-in, local, with your own key)

- `pnpm eval` runs a separate Vitest config or a plain script over the same `fixtures/`, using the
  OpenRouter adapter. Any `try/catch` stays in an `*.adapter.ts`, as AGENTS.md requires. It samples
  each case N times (start with N=5) with the cache off.
  - It reports a per-fixture pass rate, plus a "clamp-override rate" (how often the rules had to
    correct the model). That rate is the best signal of prompt quality.
  - Regression fixtures target pass^k ≈ 100%. Aspirational cases like honest-vs-boilerplate can
    sit lower and graduate later
    ([Anthropic, Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)).
- **Pairwise fixtures for relative behaviour.** For "honest 'I'm bored' fares better than
  boilerplate", assert an ordinal comparison (deny < hold < grant, then minutes). Don't assert an
  absolute outcome. This is a deterministic version of OpenAI's pairwise-comparison advice
  ([OpenAI best practices](https://developers.openai.com/api/docs/guides/evaluation-best-practices)).
- `pnpm eval --record` rewrites `recorded.*` from one fresh sample per fixture. Review the diff in
  the PR like any fixture change.
- Write `evals/results/<promptVersion>__<model>.json` with pass rates. Commit it if you want history
  in git. No hosted platform is needed at this size.
- Optional later step: a `workflow_dispatch`-only GitHub job with an OpenRouter key secret. It
  should be `continue-on-error`, path-filtered to `packages/decision/**`, and skipped for forks,
  which is Sentry's pattern. It is still not part of `pnpm check`.

### Trade-offs

- Replay only proves that _the recorded answer_ passes. It cannot catch a regression in the model
  or the prompt between recordings. The stale-hash guard limits that gap to "someone forgot to run
  `pnpm eval` before re-recording". You can't close that gap without spending money in CI.
- One recorded sample per fixture hides variance. The pass rate from the live run is the real
  signal. Recordings are for wiring and clamp coverage.
- 30 fixtures sits within Anthropic's suggested "20-50" starting range. Grow the set from real
  user-reported failures, not invented ones
  ([Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)).

### What to avoid

- **Live calls or LLM-as-judge inside `pnpm check`.** They are non-deterministic, need secrets,
  break on fork PRs and cost money. Every surveyed project that runs live evals keeps them in a
  separate script or workflow.
- **A 100% gate on live sampling.** It will flake. Pass rate is a product decision
  ([hamel.dev](https://hamel.dev/blog/posts/evals/)).
- **Asserting exact `nudge` text or raw model JSON equality.** Assert the accepted-answer set and
  the post-clamp result instead
  ([Anthropic: grade outcomes](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)).
- **Relying on `strict: true` or schema numeric bounds alone.** Enforcement varies by provider
  ([OpenRouter](https://openrouter.ai/docs/features/structured-outputs),
  [vercel/ai](https://github.com/vercel/ai/blob/main/contributing/decision-schema-compatibility.md)).
- **Taking a dependency on tools that are going away:**
  - Evalite was "Deprecated and no longer maintained" and archived on Nov 9, 2026. Its README
    points to Langfuse ([mattpocock/evalite](https://github.com/mattpocock/evalite)).
  - OpenAI's hosted Evals platform is "scheduled to shut down on November 30, 2026"
    ([OpenAI best practices](https://developers.openai.com/api/docs/guides/evaluation-best-practices)).
  - promptfoo and vitest-evals are active alternatives if you later want a framework. A plain
    Vitest config plus a small script covers 30 fixtures without one.
- **Knip/`pnpm check` friction (Detour-specific).** The eval entry file and any eval-only
  dependency must be declared as Knip entries. The eval file must not match the default test
  include glob. A `*.eval.ts` suffix with its own config is the LangSmith and Sentry convention
  ([LangSmith vitest-jest](https://docs.langchain.com/langsmith/vitest-jest),
  [sentry-mcp package.json](https://github.com/getsentry/sentry-mcp/blob/main/packages/mcp-server-evals/package.json)).

## Unverified / gaps

- `@sentry/roach` (Sentry's model-call recorder) has no public docs that I could find. How it keys
  recordings is unknown.
- LangSmith's `LANGSMITH_TEST_CACHE` is documented for pytest only. I found no first-party
  statement that the JS Vitest integration supports it.
- `@fast-check/vitest` seed/replay details were not read from first-party docs.
- I did not read the Evalite docs site's caching page (the project is archived anyway).
- No source gives a cost figure for a 30×N OpenRouter eval run. It depends on the chosen model and
  was not estimated.
