# Evidence protocol (Pass 3)

Findings reach the developer as **CONFIRMED** (proven) or **SUSPECTED** (reasoned only). This
protocol defines the evidence tools in cost order and the net-zero rules that make running them
safe.

**Prefer CONFIRMED.** Running code to settle a question is the entire reason this auditor exists
rather than a static review. A coverage gap you verified by reading/grepping the suite is
CONFIRMED — the absence is a fact. Reserve SUSPECTED for a concern you genuinely could not
evidence, and state why (budget spent, non-deterministic, environment-limited). A report that is
mostly SUSPECTED means the audit under-invested in evidence — fix that before writing it.

## 0. Snapshot first (mandatory)

Before any evidence step, capture the starting state so restoration can be *verified*, never
assumed:

- `git status --porcelain` → the working-tree snapshot (keep the exact text).
- `git stash list` → so a stash you create later is distinguishable.

Every step below must leave `git status --porcelain` identical to this snapshot. The developer's
uncommitted work — often the very test files under audit, and untracked — is sacred: it must end
exactly as they left it.

## 1. Run the suites under audit

From the repo root:

- Module Unit/Integration: `cd packages/voltis-framework && bun test <paths under src/modules/…/tests>`
- Feature tier: `bun run test:feature:all` (note: `test:all` targets `src/` only and does NOT
  include `tests/Feature` — run the feature tier explicitly when feature files are in scope)
- Named module shortcuts exist in the root `package.json` (`test:http`, `test:config`, …)

Record pass/fail counts and runtime for the report's Manifest. A suite that does not pass as
committed short-circuits the audit: report it immediately (rating gate: level 1).

## 2. Targeted runs

Narrow to a file or a single case for suspects:

- `bun test <file>`
- `bun test <file> -t "<test name pattern>"`

## 3. Probe files — your own throwaway tests (explicitly allowed)

Writing and running your own test is the fastest concrete evidence, and it is allowed — this is
how you turn a "maybe" into a CONFIRMED finding when the assertion you need does not exist:

- Create `__audit_probe__.test.ts` in the relevant tests directory (the name marks it
  unambiguously as audit residue). Use it to prove a suspect test cannot fail, or to observe the
  implementation's real behaviour directly.
- Probes interrogate; they never define new contracts and are never proposed as suite additions.
- Run it, record the result, **delete it immediately**. Zero probe files exist at report time.

## 4. Stash — test logic against a clean base (allowed, tightly controlled)

Use when a finding needs the developer's changes temporarily removed — e.g. proving a *new* test
actually fails against the pre-change implementation (that it genuinely guards the new
behaviour), which is strong evidence the test is not vacuous.

- Prefer a **pathspec-scoped, uniquely-named** stash so only what you need moves and it is
  unmistakable: `git stash push -m "audit-temp <scope>" -- <impl-path…>`.
  Plain `git stash push` leaves untracked new test files in place (good — you rarely want them
  stashed); add `-u` only when you deliberately need untracked files parked.
- Do **one** thing, then restore immediately: `git stash pop` (or `apply` then drop the exact
  entry). **Never** `git stash clear`.
- Verify: `git status --porcelain` again matches the section-0 snapshot and your stash entry is
  gone.
- If the pop conflicts or the snapshot does not match, **STOP**. The developer's work is safe in
  the stash — the report opens with `⚠ INTEGRITY:` and the exact recovery command
  (`git stash list`, then `git stash pop stash@{N}` for the `audit-temp` entry).

## 5. Mutation spot-checks (strongest evidence — 2–5 per audit)

Budget: 2–5 per audit, spent on the highest-value guards identified in Pass 2 / Class 3.

Preconditions, per target:
- The implementation file must be clean in git: `git status --porcelain -- <file>` prints
  nothing. If it carries dev changes, do not mutate it — mark the finding SUSPECTED with the
  reason, or use the stash step to reach a clean base first.

Protocol — strictly one mutation in flight at a time:
1. Read the file; record the exact original snippet.
2. Edit: apply ONE minimal mutation (delete or invert the guarded branch, off-by-one the
   boundary, swap the thrown error class).
3. Run only the specific test(s) that claim to guard that behaviour.
4. **Immediately** Edit the exact reverse — byte-identical restore — before doing anything else.
5. Verify: `git status --porcelain -- <file>` prints nothing again.

Reading the result:
- Guarding test FAILS under mutation → guard CONFIRMED effective.
- Guarding test stays GREEN under mutation → **mutation-survivable guard, CONFIRMED** — a
  top-severity finding.

Mutations touch implementation source only — never a test file, fixture, doc, or config.

## 6. Net-zero gate (mandatory, every audit)

- Re-run `git status --porcelain`; it must equal the section-0 snapshot **exactly** — the single
  new line in `.claude/skills/test-suite-audit-voltis/audit-log.md` is the only permitted
  addition.
- Any other difference → the report opens with `⚠ INTEGRITY:` listing the residue paths (and any
  `audit-temp` stash entry) with how to recover, before anything else.
- Restoration is via **Edit** (mutations), **file delete** (probes), and **`git stash pop`**
  (stashes) — never via `git reset --hard`, `git clean`, or `git checkout` / `git restore` on
  dev-touched paths (those can erase uncommitted work).
- Never run `git add` / `commit` / `push`, and never create, switch, or delete a branch. The
  developer owns every commit and the branch state.

If an audit is interrupted mid-step, residue may exist: check `git status` for `__audit_probe__`
files, unrestored mutations, and `git stash list` for an `audit-temp` entry.
