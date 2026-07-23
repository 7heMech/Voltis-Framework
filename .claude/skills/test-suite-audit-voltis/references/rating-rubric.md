# Rating rubric — levels 1–10

Every audit ends with one level. Levels are defined by what the suite *guarantees*, never by
its size. State the level, its name, and the one-line meaning in the report, then give 1–3
concrete bullets on what would move it up exactly one level.

| Level | Name | Meaning |
|---|---|---|
| 1 | Broken | The suite fails or cannot run as committed. Nothing else matters until it runs. |
| 2 | Misleading | Green, but a confirmed wrong assertion or vacuous case sits on core behaviour — the suite actively lies about safety. Worse than missing tests. |
| 3 | Thin | Happy paths only; failure behaviour effectively untested. |
| 4 | Patchy | Some failure paths, but major behaviours or components have no coverage, or failure-path pinning is widely absent. |
| 5 | Competent | Every main behaviour covered happy + error, but pinning is incomplete and type-domain hazards are largely unprobed. |
| 6 | Solid | Behaviours covered and failure paths pinned; several hazard classes or boundaries still missing; minor rules deviations remain. |
| 7 | Strong | Conforms to the internal testing rules; adversarial hazard classes probed; no confirmed defects; remaining gaps are polish-level. |
| 8 | Hardened | Strong, plus evidence-verified: key guards confirmed by probe or mutation, critical assertions traced to a contract authority, no suspected wrong-assertions left open. |
| 9 | Exemplary | Hardened, plus exhaustive boundary work, correct tier placement throughout, e2e delta handled, and the suite reads as documentation. |
| 10 | Reference | Exemplary with nothing left to improve — citable in the rules as the canonical example. |

## Hard gates (applied after scoring — they only cap downward)

- Suite fails to run as committed → **1**, regardless of content.
- Any CONFIRMED wrong assertion on core behaviour → at most **2**.
- Any CONFIRMED vacuous case on core behaviour → at most **4**.
- Level **8 or above** requires the evidence pass to have actually run (suites executed, plus
  at least one probe or mutation check on the suite's key guards).
- Volume never raises a level. A 10,000-line suite with a hazard-class hole rates below a
  600-line suite without one.
- A **CODE:** finding whose test is itself sound (it correctly surfaces an implementation
  issue) does **not** lower the rating — the suite did its job. Only test-suite defects (wrong
  assertions, vacuous cases, coverage gaps) move the level.

When a gate applies, name it in the report next to the rating so the level is explainable at
a glance.
