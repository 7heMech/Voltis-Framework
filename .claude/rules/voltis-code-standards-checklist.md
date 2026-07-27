# Voltis Code Standards Checklist

A short checklist of the standards violations that keep surviving into code review. Every item here is something that shipped in a real Voltis branch and had to be corrected afterwards — a record of actual misses, not theoretical style guidance.

## How to use it

Read it **before** writing code, refer to it **during**, and sweep the finished diff against it **after** — before reporting the work done. That last pass is part of "done", not an optional extra.

Keep the list short. Add to it only when a review turns up a *recurring* miss, and keep every entry concrete.

---

## 1. Never leave a catch block empty

A caught error is either handled, logged, rethrown, or surfaced. "Nothing to do here" is not a fourth option.

```typescript
// ❌ BAD — the failure vanishes
try
{
    this.controller?.close();
}
catch
{
    // Already closed.
}

// ✅ GOOD — the failure is recorded with the context needed to act on it
try
{
    this.controller?.close();
}
catch (controllerError)
{
    log().channel("HTTP").debug(
        "Closing the response stream found its controller already terminal — nothing further to tear down.",
        { ...this.describeRequestForLog(), error: String(controllerError) }
    );
}
```

A comment-only catch body is still an empty catch. If there is genuinely nothing worth recording, the `try` is probably too wide — narrow it so the call that can actually fail is the only thing wrapped.

**This includes the promise form.** `.catch(() => {})` is the same smell in different syntax.

## 2. Never silence a diagnostic the runtime gives you for free

An unhandled-rejection warning, a lint error, a type error, a runtime deprecation notice — these are the platform doing its job. Suppressing one to make output tidy hides the very signal a future maintainer needs.

```typescript
// ❌ BAD — dodges unhandled-rejection reporting; error suppression in disguise
void shutdownRun.catch(() => {});
```

If a rejection genuinely has no interested caller, fix the call site so it has one (or accept that the warning is correct and let it show).

## 3. A name must say what the thing does — never just what it is

If a reader has to open the definition, or read a comment, to know what a call does, the name has failed.

```typescript
// ❌ BAD — what does calling it do?
for (const listener of listeners)
{
    listener();
}

// ✅ GOOD — the call site reads as the action it performs
private notifyReleaseListeners(): void
{
    for (const releaseListener of releaseListenersToNotify)
    {
        releaseListener();
    }
}
```

Applies to callback parameters, loop variables, and locals — not just methods. `listener` / `handler` / `callback` on their own are type names, not action names.

## 4. A name must carry scope and unit when either could be misread

Ask: *could a reasonable reader assume the opposite scope?* If yes, the name must disambiguate — and the docblock must state it outright.

- `drainTimeoutMs` → `httpDrainTimeoutMs`, documented as **one shared window for all in-flight requests collectively, never a per-request allowance**.
- The same applies to per-item vs total, inclusive vs exclusive bounds, and any bare number whose unit is not in the name.

## 5. Absence must never encode meaning

Do not let "returned nothing" mean success, "no entry" mean allowed, or `undefined` mean default. State the outcome.

```typescript
// ❌ BAD — completion is implied by the absence of a value
type StepWorkResult = { skipped?: boolean; failure?: {...} } | undefined;

// ✅ GOOD — every outcome is named and exhaustively checkable
type StepWorkResult =
    | { readonly outcome: "completed" }
    | { readonly outcome: "skipped" }
    | { readonly outcome: "failed"; readonly error: unknown; readonly detail: string | null };
```

## 6. Never assert state before it is true

A field initialised to a value that is not yet the case is a lie the debugger will repeat back to you.

- Do not seed a "current phase" field with the first phase's name at declaration. Type it nullable and assign it when that phase actually begins.
- Do not flip a mode flag before the operation that commits the mode has succeeded.

If a nullable field feels awkward, that awkwardness is the honest cost of the value genuinely not existing yet — pay it rather than hiding it behind a plausible default.

## 7. Do not invent fixes for problems nobody reported

When a review comment expresses unease rather than a defect ("that sounds messy", "I'm not sure about this"), the correct first move is to **ask what outcome is wanted** — not to ship machinery that addresses a guess. Unrequested code added to soothe a hypothetical is worse than the hypothetical: it is now real surface area that must be maintained, reviewed, and eventually removed.

Equally: a constraint that applies to *new* code being written is not a reason to refactor existing code. Say precisely which scope a concern touches before anyone acts on it.

---

## The sweep

Scan the diff you produced against every item above. A few mechanical starting points:

```bash
# Empty and comment-only catch blocks, and the promise form
grep -rnE "catch\s*(\([^)]*\))?\s*\{\s*$" --include="*.ts" src/ | head
grep -rn "catch(() => {})" --include="*.ts" src/
```

Greps only catch the mechanical items — 3 through 7 need eyes on the diff. Read the changed hunks once, asking of each: *would a maintainer with no context misread this?*

When a sweep flags a line, check whether it is genuinely yours (`git diff master -- '*.ts' | grep -E "^\+.*<pattern>"`) before acting — a pre-existing line that merely moved during a re-indent is not this change's to fix.
