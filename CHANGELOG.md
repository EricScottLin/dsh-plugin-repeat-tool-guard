# Changelog

## 1.0.0 — 2026-11-25

- First public release.
- URL target normalisation: query/fragment removal, lowercased host, trailing noise-extension stripping.
- Failure memory: after two 4xx/5xx fetches, every variant of the target is refused.
- Per-target cap (`perTarget`, default 4).
- Unattended budgets that cancel the turn: 60 tool calls, 30 `web_fetch` calls, 15 minutes per turn, 120 `web_fetch` calls per hour.
- User messages clear duplicate/failure memory but do **not** reset the turn/hour budgets.
- Per-agent isolation for subagents.
- 10-test suite with a fake Cordis context; no runtime dependencies.

## 1.0.1 — 2026-11-30

- Pause the per-turn wall-clock budget while `ask_user_question` is waiting for
  the user. A legitimate deployment turn with a 4m49s restart confirmation was
  cancelled at 15 minutes because the approval wait counted as runaway time.
- Raise the default `maxTurnMinutes` from 15 to 45; `0` now disables the
  wall-clock budget entirely.
- Add an 11th unit test covering the user-wait pause.

## 1.0.2 — 2026-11-30

- Pause the turn clock for `wait_agent`, `job_output` and `approval/request`
  waits, in addition to `ask_user_question`.
- Preserve queued user input when a budget cancels a turn:
  `agent.cancel(..., { keepInbox: true })`.
- Reset per-target counts on a new turn (failure memory survives), matching
  the documented per-turn semantics.
- Raise the default `maxToolCallsPerTurn` from 60 to 100; long deployment turns
  with 75–150 distinct calls no longer trip the generic cap.
- Explain in the cancellation text that a legitimate long task can raise
  `maxTurnMinutes` or set it to 0.
- Add three tests: approval pause, per-turn target reset, and `keepInbox`.

## 1.0.3 — 2026-11-30

- Add per-turn token budgets: `maxBilledTokensPerTurn` (2,000,000 default;
  uncached input + output + cache write) and `maxTotalTokensPerTurn`
  (40,000,000 default; includes cache reads). Both are `0`-disable.
- This covers “few tool calls, but each one is huge”: 100 cheap bash calls and
  3 full-context fetches are not equivalent, so call count alone is not a cost
  guard.
- Thresholds are based on measured turns: normal deployment turns peaked at
  ~0.8M billed / ~28.5M total tokens; the incident’s worst turn was 54M total.
- Add two token-budget tests (15 total).

## 1.0.4 — 2026-11-30

- Add hourly token budgets: `maxBilledTokensPerHour` (4,000,000 default) and
  `maxTotalTokensPerHour` (50,000,000 default); both `0`-disable. They survive
  turn resets, covering goal/scheduled runs that stay under a per-turn cap but
  keep spending across turns.
- Thresholds from measured data: normal hourly peaks were ~1.1M billed /
  ~35.5M total tokens; the original incident reached ~65.6M total in one hour.
- Use a per-call wait map so parallel `ask_user_question` / `wait_agent` /
  `job_output` calls all pause correctly.
- Add one hourly-token test (16 total).

## 1.1.0 — 2026-11-30

- **Default change**: `maxToolCallsPerTurn` is now `0` (disabled). A fixed total
  call cap cannot distinguish a long legitimate project from a loop: the same
  session had 61-call, 75-call, 123-call and 149-call normal turns.
- Add hard exact-repeat guard for every tool: the 7th identical tool+args call
  is denied, the 10th cancels the turn (`maxIdenticalCalls: 6`,
  `cancelIdenticalCalls: 9`). Progress/wait tools are exempt.
- Add directory failure bucket: after two failed fetches in one host+directory,
  every other file name there is refused (`maxBucketFailures: 2`). This catches
  `core(1).ts` → `core(2).ts` numbered guessing.
- Raise default `maxTurnMinutes` from 45 to 120; long project turns are not
  cut at 45 minutes.
- Keep per-target, per-turn/hour fetch, and per-turn/hour token budgets.
- Add three tests: 200 distinct calls allowed, identical-call block, directory
  bucket (19 total).

## 1.1.1 — 2026-11-30

- README: add a “fallbacks, false positives and presets” section.
- Explain billed vs total tokens (2M/4M vs 40M/50M), list the error keyword for
  each limit, and give long-project / strict-unattended presets.
- No runtime changes; 19 tests unchanged.
