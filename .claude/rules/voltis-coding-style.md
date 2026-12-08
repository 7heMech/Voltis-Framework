# Voltis Coding Style Rules

## General style
- Write clean, readable, elegant TypeScript
- Prefer clarity over cleverness
- Use strong, explicit naming
- Avoid over-engineering
- **Lay code out evenly, for reading.** Sibling declarations share one shape (if one callback needs a block body, its siblings get one too), separated by blank lines; name a callback rather than inlining it in a call's arguments; give a type written out more than once a name. Tidying a layout never changes its logic.
- Do not leave in dead-code, always remove it, unless it is documented for future use and has a TODO comment.

## Laravel-inspired style
- Code should feel developer-friendly and expressive
- Prefer straightforward APIs
- Use dependency injection where useful
- Keep orchestration code readable
- Avoid unnecessary boilerplate

## Classes
- Classes should have one clear responsibility
- Public APIs should be simple and intentional
- Hide unnecessary internal complexity
- Prefer constructor injection for dependencies where relevant

## Types
- Use types or interfaces only where they improve clarity
- Do not create excessive type indirection
- Keep types close to the module they belong to

## Comments
- Do not add noisy comments or restate what the code already expresses.
- Only add comments where intent, invariants, or reasoning are not obvious from the code itself.
- Prefer self-explanatory naming over explanation comments.
- **Length:** Single-line comments are the default. Multi-line block comments or multi-paragraph JSDoc are fine when they add **worthwhile context** that names alone cannot carry (for example: production or minifier semantics, security or containment guarantees, cache or resolution keys, or a contract future maintainers must not break). Use that sparingly — not on every method or field — so the codebase is not flooded with long blocks that merely narrate obvious code.
- **Plain sentences, never compressed.** A comment, docblock or log message must read correctly on a first pass by someone new to the code: spell a state out rather than hint at it (`no longer reserved by this worker`, not `no longer this worker's`; `without the attempt counting against its attempts`, not `its attempt given back`), name the thing meant (`the failed jobs table`, not `its failed jobs`), describe what the code does in concrete terms, never through an idiom or figure of speech (`will not be retried`, not `failed for good`; `logs nothing`, not `without a word`), and give the cause and the consequence wherever a reader needs them to act. Brevity never justifies a sentence that has to be decoded.
- **State the current contract, not the prior behaviour.** Production code comments and documentation describe what the code does *now* and why — they do not narrate what it used to do. Avoid framings like "before this check…", "used to fall back…", "previously…", or "the old behaviour…". Roughly 90% of the time prior behaviour is noise that ages badly: the reader cares about the current invariant, and git history already records the change. Mentioning past behaviour is acceptable in just two cases: (1) **regression tests**, where naming the bug class being guarded is durable and valuable — see *Test names and comments must be durable* in the internal-testing rules; and (2) the rare one-liner that genuinely clarifies a non-obvious logic choice, kept as present-tense rationale ("no framework-side default, so a missing file fails loud") rather than a history lesson. When in doubt, delete the history and keep the contract.

### Comment form

A comment of one line is written `//`. A comment of more than one line that sits outside a function body is a `/** */` block, never a run of `//` lines: a file's header, and a note above a class, a member, a type, a constant, an exported function, or a property of an object literal, which covers every setting in an app's `config/*.ts` files. A block reads as one comment that belongs to what is under it; a run of `//` lines reads as loose lines, which are easy to split or merge by accident.

```typescript
// ✅ GOOD
export const sessionConfig: SessionConfigShape = {
    // A session nobody has used for this long has expired.
    idleTimeout: Duration.ofDays(7),

    /**
     * A session expires this long after it was created, however much it is
     * used. Signing a user in starts the count again. Written in days, since
     * a month has no fixed length.
     */
    absoluteTimeout: Duration.ofDays(30),
};

// ❌ BAD — a comment of several lines written as a run of // lines
export const sessionConfig: SessionConfigShape = {
    // A session expires this long after it was created, however much it is
    // used. Signing a user in starts the count again. Written in days, since
    // a month has no fixed length.
    absoluteTimeout: Duration.ofDays(30),
};
```

- **Inside a function body, `//` is the form,** at any length.
- **These stay `//` at any length:** a comment at the end of a code line; a tool directive such as `// @ts-expect-error` with its reason; the `// Composed over …` first line of a fixture's override file, which the feature-testing rules require (a description under it is a block); and the section comments of a module's `main.ts` barrel.
- **Wrap a block at the width the file already uses,** with ` * ` before each line. ` * ` is as wide as `// `, so a run of `//` lines turned into a block keeps its wrapping. A single-line `/** … */` is only for a short sentence that fits on its line; anything longer is a block of several lines.
- **Inside a block,** a line holding only ` *` separates paragraphs, and no such line follows `/**` or comes before `*/`. Example code in a comment goes after a separating ` *` line, indented four spaces past the ` * `, and stays inside the block, never as commented-out `//` lines beside it:

  ```typescript
  /**
   * Optional read/write split. Omit both for a single pool.
   *
   *     read: { hosts: ['replica-1.internal', 'replica-2.internal'] },
   *     write: { host: 'primary.internal' },
   */
  ```

- **Older code** still holds `//` runs above declarations. Write every new comment in this form, and convert a comment when you edit it. Converting the rest of a file is a change of its own, never part of an unrelated one.

## Error handling
- Fail clearly
- Use meaningful error messages
- Do not silently swallow framework-level failures
- An error answer tells the client what was wrong with its request, never how the server is built or set up; the detail stays in the exception's message for the server, behind a `clientMessage` (code-standards checklist, item 10)
- An error message that is only an HTTP status's name is written as HTTP writes it, with no full stop (`Not Found`, so a JSON body reads `404 Not Found`); a message that is a sentence keeps its full stop

## Object literals

Never use shorthand method syntax in object literals. Always use the explicit `key: function(params)` form so the intent is immediately clear when reading.

```typescript
// ❌ BAD
const source = {
    start(controller) { controller.close(); }
};

// ✅ GOOD
const source = {
    start: function(controller) { controller.close(); }
};
```

Function references (`key: namedFunction`) are fine — the rule only bans the `name(args) {}` shorthand syntax. References are appropriate when the function needs TypeScript overload signatures (which can't be expressed in an inline `function()` literal) or is reused across multiple object literals.

```typescript
// ✅ GOOD — named function reference, e.g. when overloads are required.
// The signatures below are the real `v.array(...)` overloads from
// `Validation/Helpers/v.ts` — concrete, compiling TypeScript that
// demonstrates the pattern rather than pseudo-code.
function arrayField<Item extends FieldValidator<any, any, any>>(item: Item): ArrayField<Item>;
function arrayField<Shape extends SchemaShape>(shape: Shape): ArrayField<SchemaValidator<Shape>>;
function arrayField(arg: FieldValidator<any, any, any> | SchemaShape): ArrayField<any> { /* ... */ }

const v = {
    array: arrayField,
};
```

## Reference-First Wiring

Prefer class/instance references over string aliases for framework wiring and configuration; use strings only when required by an explicit external API or standard.
- Prefer type-safe imports: When wiring framework components, import concrete classes/types and pass references directly to preserve static checking and refactor safety.
- No string indirection unless justified: If a string key is introduced, document why a reference-based API cannot be used (e.g. external protocol boundary, serialisation, CLI/user input)

## Request input is a frozen read-model

Parsed request input is **immutable**. The form, query, JSON, and XML views — `request.body.*`, `request.query.*`, and the parsed `request.json()` / `request.xml()` — are **deep-frozen** once built, so a write at any depth throws. Never mutate request input; derive from it instead. The sanctioned patterns:

- **Read** via `request.body.*` / `request.query.*` (typed accessors, `as` / `tryAs` for coercion).
- **Derive** by validating into a fresh typed object (`request.validate(...)`), a local variable, or `structuredClone(...)` / spread for a mutable copy.
- **Normalise app-wide** with an input transform — it runs *before* the freeze.
- **Carry computed data forward** via the `context` state map (`context.set` / `get`), never by writing it back onto the request.
- **Low-level raw / mutable access** stays on `request.text()` / `bytes()` / `arrayBuffer()` / the native `request.formData()` / `request.url.searchParams`.

Framework code that builds an input view freezes it through the single `InputViewFreezer` primitive — form, query, JSON, and XML all share it — and never hands back a half-frozen structure. Full rationale: `packages/voltis-framework/docs/core-concepts/http/immutable-input.md`.
