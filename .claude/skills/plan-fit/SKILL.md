---
name: plan-fit
description: Adversarially review an implementation plan against the Voltis framework codebase, then repair the plan. Use whenever a plan exists for a new Voltis module, feature, or refactor and the question is whether it fits the framework as it works today — before presenting any non-trivial plan for approval, when the user asks to "check the plan", "review the plan against the framework", "make the plan airtight", "did we miss anything", or mentions sharp edges / conventions / framework fit. Also use proactively as the final step of writing any substantial Voltis implementation plan, even when the user has not asked — plan-writing and plan-fit are two different jobs, and Voltis is big enough that the second is never optional for multi-module work.
---

# Plan Fit — adversarial framework-fit review for Voltis plans

## Why this exists

Voltis is a many-module framework whose parts are deliberately coupled: a framework-module array whose *order* is pinned by tests, a reserved logging-channel set with coverage scanners, a global-slot reset sweep, fixture trees that must carry every required config file, two execution channels (HTTP and console) with different lifecycles, and docs that state contracts tests enforce. A plan written while focused on the new feature's internals will be right about the feature and quietly wrong about the seams — every "missed detail" post-mortem in this repo has been a seam, not a feature bug. This skill is the second half of planning: attack the finished plan as though it will break the framework, prove or refute every claim against real source, then repair the plan itself.

The output of this skill is a **better plan file** plus a short report. It never touches framework code, and it never executes the plan.

It is chiefly a tool for the agent that writes and carries out the plan, to keep that work on track. The agent fixes what it can itself, and the report shows the user only what needs them.

## Inputs

1. **The plan.** Use, in order of preference: a path passed as the skill argument; the active plan-mode plan file; a plan file named earlier in the conversation. If none exists, say so and stop — this skill reviews plans, it does not write them.
2. **The spec.** If the plan names a design document or spec it implements, read that document in full before reviewing — mandate C below is impossible without it. A plan with no spec skips mandate C.
3. **The map.** `references/coupling-surfaces.md` (in this skill's directory) lists traps that have caught plans before, grouped by area. Read its *Cross-cutting* section and the sections for the areas the plan touches, as where to *start* looking, never as the boundary of the hunt, and re-verify every entry you rely on against live source. The review keeps it true as it goes (*Keep the map true*, under *Applying the findings*).

## The review — three mandates

Launch the review as read-only subagents when the Agent tool is available (a single thorough reviewer with all three mandates works well; split into up to three parallel agents — one per mandate — when the plan is large). Without subagents, run the same mandates inline, sequentially. Either way, the reviewer instructions are non-negotiable:

- **Verify against actual source.** Never take the plan's file references, line numbers, or behavioural claims on trust — the whole value of the pass is independent verification. A plan claim that checks out is not listed; findings only.
- **Evidence or it didn't happen.** Every framework-fit finding carries `file:line` evidence. A hunch without a source reference is not a finding.
- **Tag severity**: `MUST-FIX` (the plan as written breaks something or contradicts its spec), `SHOULD` (a real gap or rot-risk the plan ought to cover), `NOTE` (worth recording; judgement call). End with a one-line overall verdict.

### Mandate A — rules compliance

Check everything the plan *prescribes* against `CLAUDE.md` and every file in `.claude/rules/`. The recurring misses: module anatomy (register/boot/shutdown shapes, the always-declare-boot convention), facade/slot anatomy and the two lifetimes, the DI global-accessor litmus test ("if the consumer is wired, thread it"), explicit `typeName` literals and `displayName` (minification safety), `Types/` holding types only, export discipline on `main.ts`, config access (`config()`/`env()` only), UTF-8 boundary duties, Result-vs-throw, sanitise-at-the-echo, naming and British English. Flag both what the plan gets wrong and what it silently omits.

### Mandate B — framework fit

The questions this mandate exists to answer — ask them all, explicitly:

- What **sharp edges** does this plan introduce, in the new code or in the modules it touches?
- Does it **break any convention** the codebase currently holds everywhere else?
- Does the feature work on **every channel — HTTP requests, console commands and queued jobs**? (See the channel section below; this check is mandatory for every plan, because the kernels have different lifecycles and a feature that only considered HTTP is the single most common gap.)
- If this lands exactly as planned, what **framework logic is missed** — hooks not implemented, seams not wired, states not rendered?
- Is the plan **compatible with every module** it brushes against — container, request scope, logging, shutdown, config, console io, server lifecycle?
- Does the plan make **other areas of Voltis sharper or duller** — does it degrade an existing guarantee, invalidate a doc claim, or leave a test asserting something no longer true?

Then run the **blast-radius hunt**, which is the part naive reviews skip: search for every *existing* artefact the change invalidates. Existing tests that pin counts, orders, names, or membership (module arrays, channel sets, shutdown order, boot output); fixture trees that must gain a new required file; docs that state a contract the change moves (deploy-contract tables, reserved lists); scripts and e2e harnesses that boot or build the touched apps. The coupling-surfaces map lists known offenders; the hunt must also look for ones the map does not know, and reports what it finds as a framework recommendation.

### Mandate C — spec fidelity

Sweep the design document section by section and confirm every in-scope element maps to a plan step **or an explicit deferral** — silent omission is the defect, not deferral itself. List anything in the plan that *contradicts* the spec. Where the plan deliberately diverges (a framework convention beats the spec's letter), require the divergence to be **named** in the plan with its rationale — and recorded back into the spec as a changelog note at execution time, so the decision record stays true.

### Framework recommendations — what the review finds in the framework itself

A review also turns up things that are not mistakes in the plan: a sharp edge, a gap or a design weakness **already in the codebase** that the plan runs into — two code paths that must agree and are kept in step by hand, a guard too blunt for the new feature, a test that scans a folder the plan adds to, a cost every channel pays for one channel's work. These are **recommendations**. They are reported so they can be worked out while the plan is being built, by the reviewer or by the user, and are never filed away in a list to be read later.

Each recommendation says what the surface is and where it lives (file and symbol), what it does to this plan, and what to do about it, in plain sentences a reader can act on without opening the source. It carries one score:

- `CRITICAL` — the plan cannot be carried out correctly, or would ship a security or data-integrity defect, until this is dealt with.
- `HIGH` — left alone, it breaks a gate, an existing guarantee or one of the channels while the plan is carried out. Deal with it inside the plan.
- `MEDIUM` — a real weakness the plan must account for; working around it in the plan is acceptable.
- `LOW` — worth knowing while building; nothing has to change. The reviewer notes it in the plan where a step needs it, and never shows it to the user.

And one recommended response:

- **Fix in this plan** — the plan gains the step that removes the weakness. Prefer this whenever the fix is small and sits in code the plan already touches. A weakness the plan will fix is a step of the plan and is recorded nowhere else.
- **Work around in this plan** — the plan says how it avoids the weakness, which stays as it is.
- **Leave for later** — outside this plan's scope. Name it as a candidate ticket for the user to raise; this skill never raises one.

Behaviour that is intended, and that the plan already fits, is not a recommendation: a recommendation must change what someone does. Where the plan's own wording gets such behaviour wrong, that is a finding against the plan.

## Every channel is mandatory

Every Voltis feature runs under three kernels, and they differ in exactly the ways that break naive plans. Check the plan against each:

- **HTTP**: per-request `RequestScope` frames opened by the HttpKernel; streamed responses keep the frame alive until stream settlement; graceful shutdown runs the full coordinator (framework `shutdown()` hooks included).
- **Console**: per-invocation frames opened by the ConsoleKernel (`runsInRequestScope = false` opts out — `serve` does); one-shot commands **do run the shutdown coordinator** (`runFromCommandLine()` awaits `shutdown()` before the entrypoint's `process.exit`), so a resource a command acquires is released by a framework `shutdown()` hook or by the command itself, and timers must still be unref'd because in-process `callCommand` callers and `bun test` never `process.exit`; non-serve boots have **no io surface** and a WARN console-transport floor, so boot-time information must flow through `log()` at levels that survive it.
- **Jobs**: `JobKernel` runs each attempt in a `JOB` frame and a clean async context of its own, with a unit of work of its own; an attempt belongs to no caller's request, reads from the database's write side from its start, and runs inside a queue worker, a long-running console process.

Per-invocation state that must work on every channel belongs on a request-scoped service resolved through the frame's store, not on a channel's context: an `OUT_OF_BAND` frame's context is a bare `{}`. A plan that renders output, opens sockets, starts timers, or stores per-invocation state has obligations on each channel. Name them.

## Applying the findings

Triage every finding, then repair the plan — this is a skill that *fixes*, not one that merely reports:

1. **Fix / extend / account**: fold `MUST-FIX` and accepted `SHOULD` findings into the plan file — new steps, corrected mechanisms, added existing-test maintenance, widened verification. Preserve the plan's structure and voice; repair it, don't rewrite it.
2. **Rebut with evidence**: a finding the reviewer got wrong is rebutted with a source reference, not silently dropped. If you cannot rebut it with evidence, it is not wrong.
3. **Escalate judgement calls**: findings that trade off against the user's stated intent (scope growth, a spec change, a doc-policy question) are surfaced in the report for the user's decision, marked clearly — do not decide unilaterally and do not bury them mid-plan.
4. **Never weaken to pass**: the repair must never delete a verification step, soften a green-gate, or drop coverage to make a finding disappear.
5. **Decide each framework recommendation**: the reviewer decides, and edits the plan, when the response is clear and stays inside the plan's scope — fold in the fix, or state the workaround. It goes to the user, marked as needing their decision, when it would grow the plan's scope, change behaviour the user has settled or the spec states, or is work for a later ticket. Every `CRITICAL` is shown to the user with what was done about it, whoever decided.
6. **Keep the map true**: an entry the review relied on and found false, fixed, or stated by a rule file or a module `CLAUDE.md` is corrected or deleted in the same pass. An entry is added only when the bar at the top of the map holds, which is rare: what a review finds is almost always fixed in the plan, worked around, or a candidate ticket, and none of those goes in the map. (In plan mode, where only the plan file is writable, list the map edits in the report and make them right after plan mode ends.)

The plan file is the only artefact this skill modifies, apart from keeping the map true. Framework source, tests, fixtures and docs are read-only to this skill — the plan *describes* changes to them; execution makes those changes later.

## The report

The report is for the user, so it shows only what needs them. Everything the reviewer settled is in the plan itself, and is counted here, not listed.

```
## Plan-fit review — <plan name>

Reviewed against: <spec doc + repo state (branch/commit)>; <any limit on the pass>
Verdict: <one line — is the plan now fit to execute?>

For you:
- <score or tag> <what it is, in one plain sentence> — <the choice, and what the reviewer recommends>
  (every CRITICAL with what was done about it; every judgement call; every recommendation that needs your decision; each candidate ticket scored MEDIUM or above)
  or: Nothing needs you.

Handled: <a> plan findings fixed, <b> rebutted; <c> recommendations fixed in the plan, <d> worked around; <e> map entries corrected or deleted, <f> added.
```

Keep the report honest: if the review found nothing, say so plainly rather than inventing findings — a clean pass on a small plan is a real result. If the review was constrained (no subagents, spec missing, time-boxed), name the constraint so the user knows what the pass did and did not cover.
