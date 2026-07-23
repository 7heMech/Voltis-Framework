# The independent adversarial audit (Pass 2)

Pass 1 checks the suite against the house rules. This pass is different: assume the suite is
trying to deceive you. A test suite can be fully rules-conformant and still worthless — these
are the four failure classes that make a green suite lie, and how to hunt each one. Findings
here are the audit's primary product.

## Class 1 — Wrong assertions (tests that pin the wrong behaviour)

A test that asserts incorrect behaviour converts a bug into a protected contract: later, when
the bug is fixed, the test fails and lends false authority to the broken expectation.

Hunt method:
- For each high-value assertion, trace the expected value to an **authority independent of the
  implementation**: the documented contract (`packages/voltis-framework/docs/**`), the external
  standard when the feature implements one (RFC, WHATWG, ECMA — cite the clause), or the
  implementation's stated intent (JSDoc contracts, error messages, config schema).
- A test that agrees with the code but contradicts the docs or standard has **enshrined a
  bug**. Report the three-way mismatch (test vs code vs authority). Never resolve it yourself.
- Check expected values were derived independently, not laundered from implementation output —
  a test whose expectation is "whatever the code printed when I ran it" pins behaviour, not
  correctness. Tell-tales: bizarrely precise expected values with no derivation, snapshot-style
  equality on complex output, expectations that mirror internal formatting quirks.
- Prioritise assertions where a wrong pin costs the most: error paths, boundary values, wire
  formats, encodings, ordering guarantees, and anything a userland app would build on.
- **Direction of fix — codebase-first.** When the mismatch means the *code* is wrong, the
  remedy is a **CODE:** finding: the implementation is corrected to meet the authority, and the
  test is left to fail against the current code (or noted as already correct). Never recommend
  bending a test to match a wrong implementation — the codebase is the priority, not the
  test's green.

## Class 2 — Vacuous tests (green for the wrong reason)

A vacuous test cannot fail, or passes for a reason other than the one its name claims.

Known patterns — check each explicitly:
- **Unpinned failure paths** — asserting only `.ok === false` or a bare `.toThrow()` when the
  subject has multiple rejection paths. The internal testing rules define the required pinning;
  this pass verifies the pin actually discriminates (would the assertion still pass if a
  *different* validator fired?).
- **Tautologies** — expected value computed by the same helper or constant the implementation
  uses; the test can never disagree with the code.
- **Over-mocking** — the subject under test is faked, so the test exercises the fake.
- **Async leaks** — missing `await` on the asserting call, assertions inside callbacks that
  never execute, floating promises whose rejection is swallowed after the test passes.
- **Setup-failure masking** — the test would still pass if its setup silently failed (empty
  fixture satisfying an emptiness-shaped assertion is the classic).
- **Copy-paste drift** — two differently-named tests asserting the same thing; one of the two
  named behaviours is uncovered.

Evidence: for the strongest suspects, prove it — run the test against a deliberately wrong
expectation or a directly-observed actual value via the probe protocol. A test that cannot
fail is CONFIRMED vacuous.

## Class 3 — Mutation-survivable guards

For every guard-style test ("rejects X", "throws on Y", "caps at Z"), ask the rules' own
litmus question with real evidence: **if the guarded branch were deleted or inverted, would
this test fail?**

- Reason first over the implementation — most candidates clear or fall on inspection.
- For the 2–5 highest-value guards, prove it with the mutation protocol in
  `evidence-protocol.md`. A guard test that stays green while its branch is broken is a
  CONFIRMED finding of the most serious kind.
- Prioritise: validation gates, limit enforcement, error-class mapping, security-relevant
  rejections, ordering and idempotency guarantees.

## Class 4 — Coverage theatre (volume without the hazards)

Ten thousand lines of tests can still miss the one input that matters. Volume manufactures
false confidence; this class exists to puncture it.

Method:
- Build a **behaviour inventory** from the implementation under audit: public methods, branch
  points, thrown error classes, config keys read, boundary constants, documented options.
- Map test cases onto the inventory. Orphan behaviours — public surface with no case — are
  findings, ranked by blast radius.
- Apply the type-domain hazard checklist from the internal testing rules to the types the
  implementation actually handles (numbers: NaN / ±Infinity / -0 / precision / safe-integer;
  strings: surrogates, combining marks, normalisation forms, empty, huge, control characters
  as escapes; dates: DST, leap, invalid; collections: empty / single / sparse / duplicates /
  prototype keys; parsers: delimiter-in-input, escape-in-input, backtracking). Missing hazard
  classes are findings even when line coverage is high.
- **Anti-theatre rule:** case count and line count never raise the rating. Only behaviour and
  hazard coverage do.

## Cross-cutting lens — tier placement

While auditing, note cases sitting at the wrong tier per the feature-testing rules: a feature
test re-running a unit matrix over the wire, a unit test hand-assembling half the framework, an
integration flow duplicated black-box for no assembled-surface reason. Wrong-tier work is a
finding (it slows every future run and blurs ownership), but rank it below the four classes
above unless it hides a real gap.

## Cross-cutting lens — codebase-first (the implementation may be the real fix)

Default improvements target the test, but a green, rules-conformant test can be the *symptom*
of a poor implementation it was written to accommodate: an assertion pinning an error message
that should not exist, elaborate setup compensating for a missing affordance, a case bent
around an awkward API or a design smell. When the root cause is the implementation, the finding
is a **CODE:** item and its remedy is improving the code — the test follows. Never let the
recommended fix be "adjust the test to match the implementation" when the implementation is the
thing that is wrong or substandard. You edit nothing; you name the root cause and mark whether
it lives in the test or the code.
