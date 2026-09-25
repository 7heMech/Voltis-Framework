---
name: plan-fit
description: Adversarially review an implementation plan against the Voltis framework codebase, then repair the plan. Use whenever a plan exists for a new Voltis module, feature, or refactor and the question is whether it fits the framework as it works today — before presenting any non-trivial plan for approval, when the user asks to "check the plan", "review the plan against the framework", "make the plan airtight", "did we miss anything", or mentions sharp edges / conventions / framework fit. Also use proactively as the final step of writing any substantial Voltis implementation plan, even when the user has not asked — plan-writing and plan-fit are two different jobs, and Voltis is big enough that the second is never optional for multi-module work.
---

# Plan Fit — adversarial framework-fit review for Voltis plans

## Why this exists

Voltis is a many-module framework whose parts are deliberately coupled: a framework-module array whose *order* is pinned by tests, a reserved logging-channel set with coverage scanners, a global-slot reset sweep, fixture trees that must carry every required config file, two execution channels (HTTP and console) with different lifecycles, and docs that state contracts tests enforce. A plan written while focused on the new feature's internals will be right about the feature and quietly wrong about the seams — every "missed detail" post-mortem in this repo has been a seam, not a feature bug. This skill is the second half of planning: attack the finished plan as though it will break the framework, prove or refute every claim against real source, then repair the plan itself.

The output of this skill is a **better plan file** plus a findings report. It never touches framework code, and it never executes the plan.

## Inputs

1. **The plan.** Use, in order of preference: a path passed as the skill argument; the active plan-mode plan file; a plan file named earlier in the conversation. If none exists, say so and stop — this skill reviews plans, it does not write them.
2. **The spec.** If the plan names a design document or spec it implements, read that document in full before reviewing — mandate C below is impossible without it. A plan with no spec skips mandate C.
3. **The map.** Read `references/coupling-surfaces.md` (in this skill's directory). It is the accumulated list of Voltis integration surfaces that have bitten plans before. Treat it as where to *start* looking, never as the boundary of the hunt — and re-verify everything it claims against live source, because file contents and line numbers rot.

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
- Does the feature work on **both channels — HTTP requests AND console commands**? (See the channel-duality section below; this check is mandatory for every plan, because the two kernels have different lifecycles and a feature that only considered HTTP is the single most common gap.)
- If this lands exactly as planned, what **framework logic is missed** — hooks not implemented, seams not wired, states not rendered?
- Is the plan **compatible with every module** it brushes against — container, request scope, logging, shutdown, config, console io, server lifecycle?
- Does the plan make **other areas of Voltis sharper or duller** — does it degrade an existing guarantee, invalidate a doc claim, or leave a test asserting something no longer true?

Then run the **blast-radius hunt**, which is the part naive reviews skip: search for every *existing* artefact the change invalidates. Existing tests that pin counts, orders, names, or membership (module arrays, channel sets, shutdown order, boot output); fixture trees that must gain a new required file; docs that state a contract the change moves (deploy-contract tables, reserved lists); scripts and e2e harnesses that boot or build the touched apps. The coupling-surfaces map lists the known offenders; the hunt must also look for ones the map does not know yet.

### Mandate C — spec fidelity

Sweep the design document section by section and confirm every in-scope element maps to a plan step **or an explicit deferral** — silent omission is the defect, not deferral itself. List anything in the plan that *contradicts* the spec. Where the plan deliberately diverges (a framework convention beats the spec's letter), require the divergence to be **named** in the plan with its rationale — and recorded back into the spec as a changelog note at execution time, so the decision record stays true.

## Channel duality is mandatory

Every Voltis feature runs under two kernels, and they differ in exactly the ways that break naive plans. Check the plan against both:

- **HTTP**: per-request `RequestScope` frames opened by the HttpKernel; streamed responses keep the frame alive until stream settlement; graceful shutdown runs the full coordinator (framework `shutdown()` hooks included).
- **Console**: per-invocation frames opened by the ConsoleKernel (`runsInRequestScope = false` opts out — `serve` does); one-shot commands **do run the shutdown coordinator** (`runFromCommandLine()` awaits `shutdown()` before the entrypoint's `process.exit`), so a resource a command acquires is released by a framework `shutdown()` hook or by the command itself, and timers must still be unref'd because in-process `callCommand` callers and `bun test` never `process.exit`; non-serve boots have **no io surface** and a WARN console-transport floor, so boot-time information must flow through `log()` at levels that survive it.

A plan that renders output, opens sockets, starts timers, or stores per-invocation state has channel-specific obligations on both sides. Name them.

## Applying the findings

Triage every finding, then repair the plan — this is a skill that *fixes*, not one that merely reports:

1. **Fix / extend / account**: fold `MUST-FIX` and accepted `SHOULD` findings into the plan file — new steps, corrected mechanisms, added existing-test maintenance, widened verification. Preserve the plan's structure and voice; repair it, don't rewrite it.
2. **Rebut with evidence**: a finding the reviewer got wrong is rebutted with a source reference, not silently dropped. If you cannot rebut it with evidence, it is not wrong.
3. **Escalate judgement calls**: findings that trade off against the user's stated intent (scope growth, a spec change, a doc-policy question) are surfaced in the report for the user's decision, marked clearly — do not decide unilaterally and do not bury them mid-plan.
4. **Never weaken to pass**: the repair must never delete a verification step, soften a green-gate, or drop coverage to make a finding disappear.
5. **Grow the map**: when the review surfaces a coupling surface the map does not already list, add it to `references/coupling-surfaces.md` in the same pass — that file only earns its keep by compounding. (In plan mode, where only the plan file is writable, queue the map addition in the report and apply it right after plan mode ends.)

The plan file is the only artefact this skill modifies (plus the map). Framework source, tests, fixtures, and docs are read-only to this skill — the plan *describes* changes to them; execution makes those changes later.

## The report

End with a compact report in this shape:

```
## Plan-fit review — <plan name>

Reviewed against: <spec doc + repo state (branch/commit)>
Findings: <N> (<x> MUST-FIX, <y> SHOULD, <z> NOTE) — <fixed a>, <rebutted b>, <escalated c>

<one line per finding: tag, claim, disposition — "folded into checkpoint 5" / "rebutted: see file:line" / "needs your call">

Map additions: <new coupling surfaces recorded, or "none">
Verdict: <one line — is the plan now fit to execute?>
```

Keep the report honest: if the review found nothing, say so plainly rather than inventing findings — a clean pass on a small plan is a real result. If the review was constrained (no subagents, spec missing, time-boxed), name the constraint so the user knows what the pass did and did not cover.
