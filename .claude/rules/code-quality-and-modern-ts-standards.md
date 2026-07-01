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
