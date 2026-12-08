# Voltis Code Standards Checklist

A short checklist of the standards violations that keep surviving into code review. Every item here is something that shipped in a real Voltis branch and had to be corrected afterwards — a record of actual misses, not theoretical style guidance.

## How to use it

Read it **before** writing code, refer to it **during**, and sweep the finished diff against it **after** — before reporting the work done. That last pass is part of "done", not an optional extra.

The sweep is eyes-on-the-diff work: read the changed hunks once with the list in hand, asking of each item whether a maintainer with no context would misread the code. Construct whatever searches help at the time — no canned commands here; they rot against the codebase's real style and go quietly blind. When something is flagged, confirm the line is genuinely this change's own — a pre-existing line that merely moved in a re-indent is not this change's to fix. Read an inserted hunk with the lines around it too: a method added between another method and its docblock leaves two comments on the new one and none on the old.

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

The forms this miss keeps taking, each renamed in one review of the Mail module:

- **A word the module already uses for something else.** In mail, *receive* reads as mail arriving and *domain* as an address's domain, so `receive()`, which worked out what kind of mail a call passed, became `identifyMail()`, and `requireValuesInDomain()` became `requireValidOptions()`.
- **A verb that promises other than the body does.** `require…` only refuses; a method that checks a value and returns it reads or normalises it (`requireRecord()` became `readObject()`); `describe()`, which formats an address, became `formatForDisplay()`.
- **A type-system word where the thing has a name of its own.** `record`, `values`, `data` became `stored`, `options`, `payloadOfMailClass()`.

Aim to get the name right as the code is written: concise, but saying what happens. Before reporting work done, read each new name at a call site without opening its body, and rename any that does not read cold. A name copied from existing code is judged the same way: `requireDomain()` was copied from `JobOptionResolver`.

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

## 7. Text from outside the process is sanitised at the terminal echo

Anything rendered to the terminal that originated outside the process — file contents, argv, env values, network responses, child-process output, prompt answers — goes through `io.sanitise(...)` at the render site. Raw C0/C1 control bytes in such text can retitle the window, clear the screen, move the cursor, spoof extra output lines, and break box framing (width measurement counts the escape bytes as content).

```typescript
// ❌ BAD — status-file strings reach the box raw
const statusLines: BoxLine[] = [
    { label: "App", value: `${snapshot.appName} (${snapshot.environment})` },
    { label: "Address", value: snapshot.url },
];

// ✅ GOOD — the echo boundary is where the sanitise call lives
const statusLines: BoxLine[] = [
    { label: "App", value: `${this.io.sanitise(snapshot.appName)} (${this.io.sanitise(snapshot.environment)})` },
    { label: "Address", value: this.io.sanitise(snapshot.url) },
];
```

No output verb sanitises for you — `io.box`, `io.comment`, and `io.error` style and pad but echo content verbatim, so the call belongs on the value at the render site. The tell-tale miss is partial coverage: one command sanitising a reason string while a sibling renders the same file's fields raw. When sweeping, trace every rendered string back to its origin — "it comes from our own status file" is still outside the process, because a file is user-writable state.

## 8. A "never trusted" declaration is enforced by validation, not stated in a docblock

When a docblock declares data untrusted, every field read from it is validated to its honest domain at that boundary — the declaration is documentation; the validator is the defence. Checking `typeof` (or bare finiteness) on a value that consumers *act on* leaves exactly the gap the declaration claims to close.

```typescript
// ❌ BAD — the docblock says "never trusted blindly", but the validator checks type,
// not domain: resolvedShutdownTimeoutMs 1e21 passes, and the stop wait derived from
// it never expires
const hasValidNumbers = numberFields.every(
    (fieldName) => typeof record[fieldName] === "number" && Number.isFinite(record[fieldName] as number)
);
return record as unknown as ServerStatusSnapshot;

// ✅ GOOD — every field is bounded to what its consumers can carry, mirroring the
// writer's own domain, and the result is rebuilt field-by-field so keys outside the
// contract never reach readers
const hasValidPort = ServerStatusFile.isIntegerWithin(record["port"], 1, 65_535);
const hasValidShutdownBudget = ServerStatusFile.isIntegerWithin(
    record["resolvedShutdownTimeoutMs"], 1, MAXIMUM_SHUTDOWN_TIMEOUT_MS
);
```

The litmus: if a value can pass the boundary yet make a consumer hang, escalate, or misrender, the validation is lying about the trust the docblock disclaims. The numeric half of this is the *numeric inputs are validated to their honest domain* rule in the code-quality standards — this entry is its trust-boundary corollary, and adds the structural half: never return the parsed record itself (`as unknown as` passes unvalidated extra keys straight to readers); rebuild the result from the validated fields.

## 9. A docblock states the contract the code keeps — not the one it was meant to keep

A comment that says *always*, *never*, *dropped*, *survives* or *before any socket* is a claim about the code beside it, and it is read as fact by the next maintainer. Write it from the code as it is, and re-read the code before writing it: the miss that keeps recurring is a docblock carrying the design's intent — or an earlier version's behaviour — while the code does something narrower, later, or the opposite.

```typescript
// ❌ BAD — the comment says the lock is dropped in the inline count; the guard
// below it never inlines a locking statement, so the lock is KEPT, inside the
// wrapped derived table
/**
 * The count statement: inline when the count is a plain filter over
 * the sources — projection, ordering, windows and lock dropped …
 */

// ❌ BAD — the comment says the walk's guards fire at the first pull; they run in
// the chunker's constructor, at the call, so every case here throws before a pull
/**
 * `chunk()` hands back an async generator, so its guards fire at the
 * FIRST pull rather than at the call.
 */

// ✅ GOOD — the same fact, read off the code, with its reason
/**
 * … and a `count(*)` over the whole statement as a subquery when distinct,
 * grouping, having, limits or a set operation change what one row is, or
 * when a lock is declared: the lock is KEPT, inside the wrapped statement,
 * because Postgres refuses a locking clause beside an aggregate.
 */
```

The tell-tale forms: a universal ("every guard has a runtime twin" — one did not), a lifecycle claim ("refused at build time, before any socket" — two sites run after the rows are back), a consequence claim ("the query rejects; the connection survives" — true for a plain query, false inside a stream), and a test comment that explains *why* the assertion holds with a mechanism the code no longer has. When sweeping, treat each such sentence as an assertion to verify against the code, exactly as a reviewer verifies a claim in the docs; where the truth is conditional, write the condition. This is the docblock half of the *state the current contract* rule in the coding-style rules — that rule bans narrating the past; this one bans asserting a present the code does not have.

## 10. Nothing about the server reaches the client — and the server keeps the detail

An error answer tells the client what was wrong with its request, and nothing about how the server is built or set up: no stack trace, no runtime or library name (Bun, pg), no setting or config key (`maxRequestBodySize`, `http.trustedHosts`), no class, file or path, no statement text, no description of how a check works ("the token is replaced when the user signs in"), and no echo of a value the server compared against. That detail still matters, to the operator, so it is kept on the server: in the exception's own message, for the log and the application's handlers. Never fix a leak by deleting the detail.

The split is built in: an `HttpException`'s `clientMessage` is what the default handler shows, and its `message` is the server's own. A framework exception whose message says anything about the server sets a `clientMessage` that names only the error.

```typescript
// ❌ BAD — the client is told the runtime and its setting
return new PayloadTooLargeException(
    "The request body exceeded the server-wide transport ceiling (Bun's maxRequestBodySize).",
    { cause: readFailure }
);

// ❌ BAD — the leak is gone, and so is the operator's detail
return new PayloadTooLargeException(
    "The request body is larger than this server accepts.",
    { cause: readFailure }
);

// ✅ GOOD — the server keeps the detail, the client is told the error
return new PayloadTooLargeException(
    "The request body exceeded the server-wide transport ceiling (Bun's maxRequestBodySize).",
    { cause: readFailure, clientMessage: "The request body is larger than this server accepts." }
);
```

A 4xx is not logged by default, so a refusal whose reason is a setting (CSRF, the forwarded-request firewall) is also recorded by the default handler, at debug level, with that detail, or no one can find why requests are refused. When sweeping, read every message a new or changed `HttpException` carries as if you were a stranger probing the server: anything that tells them more than what was wrong with their own request moves to the message, behind a `clientMessage`. Pin it with a test that renders the exception and asserts the body does not contain the detail.

## 11. A comment of more than one line outside a function body is a `/** */` block

A file header, a note above a declaration, and a note above an object literal's property (every setting in a `config/*.ts` file) that runs to more than one line is written `/** … */`, never as a run of `//` lines. *Comment form* in the coding-style rules lays out the form and what stays `//`.

The miss spreads by copying: a file header copied from a `main.ts` barrel's `//` section comments, and a config setting commented in whatever form the setting above it used, until one file holds both. When sweeping, read every comment the change adds or edits outside a function body, and turn any run of two or more `//` lines into a block.
