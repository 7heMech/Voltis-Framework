# Code quality and modern TypeScript standards

Always prefer modern, current, idiomatic TypeScript and JavaScript patterns over older or legacy patterns.

Do not use a pattern just because it is valid TypeScript. Prefer the most modern and maintainable approach for a new codebase unless compatibility requires otherwise.

Optimise for, in this order:
1. Security always comes first
2. Readability
3. Simplicity
4. Maintainability
5. Type safety
6. Performance

When generating code:
- Prefer the clearest and most readable solution, not the shortest
- Prefer modern TypeScript best practices that align with the current JS ecosystem
- Avoid outdated, legacy, or overly clever patterns unless explicitly required
- Favour explicit, self-explanatory code over vague or overly abstract code
- Write code that feels elegant, minimal, and easy to reason about
- Prefer consistency across the codebase over mixed styles
- Prefer framework-quality code and API design over quick one-off patterns

## TypeScript guidance
- Use descriptive type and generic names when readability benefits
- Avoid vague naming when clearer names would improve understanding
- Use access modifiers like `private` and `protected` instead of naming conventions for privacy
- Prefer plain objects, functions, and types over classes when classes are not necessary
- Prefer `unknown` over `any` unless `any` is absolutely required
- Prefer narrow, explicit types over broad loose typing
- Avoid unnecessary generics; only use generics when they provide real value to the caller
- Avoid unnecessary assertions (`as Type`) unless there is a clear reason
- Avoid unnecessary runtime complexity and indirection
- Always declare access modifiers on every class member — public, private, or protected. Never rely on TypeScript's implicit public default.

### `unknown` is a last resort for open domains — never a fallback for a type that is merely hard to write

`unknown` (and `any`) on a public API or a return type is an escape hatch, in the same family as an `as` cast or a string alias: allowed only with a clear, stated reason that the domain is **genuinely open**. The difficulty of *authoring* a type is never that reason.

Before annotating anything `unknown`, ask the litmus question: **can I enumerate the shapes this value can take?**

- **Yes → model it precisely, even when the precise type is a recursive or self-referential union.** A type being awkward to write does not make its domain unknowable. Query-string values, for example, are always strings nested by bracket expansion, so `query.get()` returns the recursive union `QueryValue = string | readonly QueryValue[] | { readonly [key: string]: QueryValue }` — more effort to author than `unknown`, but fully knowable and far more useful to every caller.
- **No — a genuinely open boundary → `unknown` is correct**, paired with validation or narrowing at that boundary. A request *body* leaf may be a `File` or arbitrary parsed JSON, so its value type honestly is `unknown`; the caller narrows or validates before use.

The discriminator is whether the domain is **bounded**, not whether the precise type is convenient. "I don't want to write this type" and "this type cannot be written" are different problems, and only the second justifies `unknown`.

Precision compounds toward the public surface. A loose return type taxes **every** caller — forced `typeof` narrowing, lost autocomplete, lost refactor-safety — and widening is a one-way ratchet: tightening a published `unknown` / `any` later is a breaking change. So the closer a type sits to a public or userland-facing boundary, the higher the bar for precision, and the stronger the justification any fall-back to `unknown` / `any` must carry.

### Numeric inputs are validated to their honest domain — `Number.isInteger` is not a domain

A numeric input's domain is what the value *means* and what its consumers can carry — never merely "any `number` TypeScript accepts". When validating a `number`, bound it at the edge where the value stays representable, precise, and meaningful downstream:

- **Integer quantities (counts, milliseconds, bytes, ids): the floor is `Number.isSafeInteger`, never bare `Number.isInteger`.** `Number.isInteger(1e21)` is `true`, but everything ≥ 2^53 has already lost integer precision, and values ≥ 1e21 stringify to exponential notation (`"1e+21"`) — which wire formats and parsers expecting digits silently drop. The canonical in-repo example: SSE `retry` validation using `isInteger` let `retry: 1e21` pass fail-loud validation and reach the wire as a no-op the client ignored — contradicting the very contract the validation existed to enforce.
- **Add the domain's own bounds on top** — sign (`>= 0` for quantities), finiteness, and any range an external spec mandates. The litmus: if a value can pass validation yet be meaningless to — or silently dropped by — the thing it feeds, the validation is lying.
- **Do not over-police with taste caps.** Bound at the *mechanical* domain edge (safe integer, non-negative, spec-mandated range) — never at arbitrary "reasonable" limits (e.g. capping an SSE retry at one hour). What is reasonable is the application's call; what is representable and carriable is the framework's.

## Type checking — Bun never checks types, so run tsc

Bun strips types without validating them: `bun test` and `bun run` execute code whose types may be broken, so type errors accumulate silently behind green suites. A passing test run says **nothing** about the types.

- **`bun run typecheck`** (repo root or `packages/voltis-framework`) runs `tsc --noEmit` over the framework's entire source **and test** tree. A clean typecheck is part of "done" for any change touching TypeScript — test files included — swept alongside the code-standards checklist before reporting work complete.
- **`bun run typecheck:declarations`** type-checks the framework's tests and test helpers against the declaration files a release builds, in place of the source. An installed application reads those declarations, and a declaration can say less than its source, so a type the source refuses can be accepted from them with nothing in `bun run typecheck` to show it. Run it beside `bun run typecheck` for a change to a type an application can reach. The type-check workflow runs both.
- **A field that exists only to carry a type is `protected`, never `private`.** A `declare` field that holds a type parameter (a variance or brand field) is read by the compiler alone, and a refusal elsewhere in the class rests on its type. A declaration file keeps a private member's name and drops its type, so declared `private` the refusal would hold in this repository and not in an installed application. `System/tests/Unit/TypeOnlyFieldsSurviveDeclarations.test.ts` fails on one.
- Keep tests type-clean with the established conventions: branded-type expectations use `as Brand` casts (file-top consts like `const LONDON: IanaTimeZone = "Europe/London" as IanaTimeZone;`), typed accessors get explicit type arguments (`context.get<string>("key")`, `container.resolve<Service>("Token")`), and `@ts-expect-error` — always with a reason comment — is reserved for deliberately adversarial inputs the type system correctly rejects.

## API and framework design guidance
- Design APIs to be clean, intuitive, and pleasant to use
- Prefer expressive method and property names
- Prefer predictable, explicit public APIs
- Keep internal implementations simple and easy to refactor
- Prefer colocating related types, constants, and helper functions
- Follow external standards and specifications exactly when applicable

## Decision rule
If multiple valid implementations are possible, choose the one that is:
- more modern
- more readable
- more explicit
- more idiomatic in current TypeScript
- less legacy in style
