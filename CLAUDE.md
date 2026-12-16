# Voltis Framework

## British English

Use British English spelling in code (e.g. `colour`, `initialise`) except when interacting with external standards, protocols, APIs, or specifications. In those cases, always follow the official naming used by the standard (e.g. HTTP uses `Unauthorized`, not `Unauthorised`). Use British English in naming except where external standards, protocols, APIs, libraries, or specifications require official naming.

## Configuration vocabulary

When referring to a configurable or tunable value — in documentation, code comments, error messages, test names, and identifiers alike — use neutral, professional terms: **setting**, **option**, **parameter**, **control**, or **value**, picking whichever reads most precisely in context (a config field is a *setting*; a vendor-exposed capability is an *option*; a cryptographic work factor is a *parameter*). Never reach for informal hardware metaphors for tunable values: several double as slang in British English and read as crude or unprofessional, and plain terms age better and translate cleanly. When a specific value is meant, prefer its actual name (e.g. `pool.max`) over any generic label.

## If statement syntax

Never write `elseif`. Always use `else if` as two separate words. The `else if` must appear on its own new line with its own brackets, never bundled on the same line as the closing brace of the preceding block:

```typescript
// ✅ GOOD
if (condition)
{
    // ...
}
else if (otherCondition)
{
    // ...
}

// ❌ BAD
if (condition) {
    // ...
} else if (otherCondition) {
    // ...
}
```

## Commit messages

When asked for a commit message, always use the Conventional Commits format: `type(scope): short description` — where type is one of `feature`, `fix`, `refactor`, `chore`, `docs`, `style`, `test`, or `perf`. Keep the subject line around 82 characters and use imperative mood (e.g. "add" not "added"). Never commit or stage anything yourself — the user reviews and commits. The one git write that is fine without asking is `git rm`, to remove a tracked file the work deletes (one being replaced, say).

## Pull request titles

When you are asking for: PR titles are plain English and descriptive — **not** Conventional Commits format. Conventional Commits is for individual commits only. PR titles can be informal, capitalised, use plain noun phrases, and skip the `type:` prefix. Aim for something a reader scanning a list of merged PRs can understand without context.

## Context7

Use Context7 proactively whenever a task involves library or framework documentation, API references, code generation against a specific library, or setup and configuration steps. Do not wait to be asked — reach for Context7 as the first source of truth for any library-specific knowledge.

## Minification safety (must follow for all generated code)

Voltis ships a real production build pipeline (`voltis build --minify` → `dist/main.compiled.js`). Every line of code you write — framework internals, userland modules, examples, tests — must survive identifier-mangling minifiers. Inspect `packages/voltis-framework/src/modules/Container/` (especially `ServiceContainer`, `FrameworkInstanceRegistry`, `FrameworkFactoryRegistry`) and `packages/voltis-framework/docs/deployment/production-builds.md` for the in-code rationale; these patterns are non-negotiable.

The non-negotiable rules:

- **Never rely on `Function.prototype.name`, `constructor.name`, or `class.name` at runtime for lookups, dispatch, registry keys, equality checks, or routing decisions.** Minifiers collapse these to single letters (`a`, `b`, `c`), and two unrelated classes can end up sharing the same `.name`. Use constructor identity (the class reference itself) as the lookup key, or an explicit string literal you control.
- **Always pass an explicit `typeName` string literal when registering framework services.** Every `container.registerFrameworkSingleton` / `registerFrameworkSingletonFactory` / `registerFrameworkTransientFactory` / `registerFrameworkRequestScopedFactory` call must include the third `typeName` argument matching the TypeScript class name as written in userland type annotations (e.g. `'DatabaseConnection'`). The `constructor.name` default exists only for ad-hoc test ergonomics — it is never acceptable in real framework code.
- **Classes that need runtime discovery must have a statically detectable `export`.** Controllers, modules, exception handlers, providers, and anything else the AST scan / compiled class registry must reach require `export class Foo`, `export { Foo }`, or `export const alias = Foo`. Non-exported inline classes are invisible to the bundler and will silently fail in prod.
- **Prefer constructor / class references over string aliases for wiring.** This reinforces the existing reference-first wiring rule — references survive minification by identity; arbitrary strings do not unless you control them.
- **Never depend on file paths, `import.meta.dir`, `__dirname`, or filesystem layout at runtime.** Bundlers inline all source into one file; the original tree no longer exists. Module discovery, config loading, and any path-dependent logic must go through the framework's dev-vs-prod aware paths (static manifest in prod, scan in dev).
- **For human-readable diagnostics on classes that may be mangled** (exception handlers, exception classes, anything surfaced in error messages), set a `public static displayName = 'ReadableName'` and read names via `readConstructorName()` from `#voltis/modules/ExceptionHandling/readConstructorName` rather than touching `.name` directly.
- **Never use `process.env` or `Bun.env` directly.** The validated env tree (declared in `env.schema.ts`, accessed via `env()` inside `config/*.ts` and `config()` everywhere else) is the only minification-safe path — direct env reads bypass the contract that bundled builds rely on.
- **Validate by building with `--minify`.** When you finish work that touches DI registration, module discovery, exception dispatch, controllers, routing, or any reflection-adjacent feature, mention that the change should be exercised under `bun voltis build --minify` — that flag is the canonical safety check for this entire class of bug.

If you find yourself reaching for `.name`, a hardcoded file path, an unexported class, or a `typeName`-less framework registration, stop and pick a minification-safe alternative. The DIC and registry comments explain why each rule exists — read them before deviating.

## Rules

The following rule files are automatically loaded and apply to all work in this project.

**Code quality & modern TypeScript standards** — TypeScript patterns, API design principles, the type-checking workflow (`bun run typecheck`), and decision rules for modern idiomatic code.
@.claude/rules/code-quality-and-modern-ts-standards.md

**Architecture** — Module structure, boundaries, responsibility rules, and Config module usage.
@.claude/rules/voltis-architecture.md

**Character encoding** — UTF-8 at every boundary, UTF-16 in memory: the length-measure rules, the smart-normalisation rule, and what new boundary-owning modules (e.g. Database) must negotiate.
@.claude/rules/voltis-character-encoding.md

**Code standards checklist** — the Dos and Don'ts to read before writing code and to sweep the finished diff against: empty catches, silenced diagnostics, vague names, implied state.
@.claude/rules/voltis-code-standards-checklist.md

**Coding style** — General style, Laravel-inspired conventions, comments and their form (`//` for one line, `/** */` for more), object literals, and reference-first wiring.
@.claude/rules/voltis-coding-style.md

**Component design** — OOP-first component design, class ownership, preferred structure, and naming style.
@.claude/rules/voltis-component-design.md

**DI / Container system** — Why Voltis's DI is unlike InversifyJS/tsyringe/NestJS, the four resolution paths, and the mandatory reading list before touching anything in `Container/` or any `register()` body.
@.claude/rules/voltis-di-system.md

**Documentation** — Documentation structure, writing style, timing rules, and index update responsibilities.
@.claude/rules/voltis-documentation.md

**Example app policy** — Purpose, structure rules, and commit discipline for `apps/example-app/`.
@.claude/rules/voltis-example-app-policy.md

**Facades & app-level helpers** — The three-layer anatomy (helper / facade / global slot), naming and pairing conventions, the `GlobalServiceSlot` contract, and the reset-registration duty.
@.claude/rules/voltis-facades-and-helpers.md

**Framework general rules** — Imports, generics, naming conventions, exports, enums, TODOs, and Config usage.
@.claude/rules/voltis-framework-general-rules.md

**Internal testing** — Bun test runner usage, module-local test structure, fixture usage, coverage expectations, timing rules, and the example app's build smoke, frozen until VOLT-939.
@.claude/rules/voltis-internal-testing.md

**Module pattern** — Module organisation, DI registration via `FrameworkModule`, and public API export discipline.
@.claude/rules/voltis-module-pattern.md

**Naming conventions** — Class, method, function, variable, parameter, and boolean naming rules.
@.claude/rules/voltis-naming-conventions.md

**OOP & file design** — Class ownership, helper function rules, file structure, and Laravel-inspired hard rules.
@.claude/rules/voltis-oop-framework-design.md

**Result usage** — When to return `Result` vs throw, the Exception-subclass invariant, the no-retrofit policy, and the boundary-tool rule.
@.claude/rules/voltis-result-usage.md

**Userland app structure** — MVC+DDD hybrid layout, module structure, dependency direction, and import aliases.
@.claude/rules/voltis-userland-app-structure.md

**Versions and dependencies** — The supported Bun version and its one source, how a dependency's version is declared (exact, or patch releases only for cosmetic packages), when a dependency is updated, and why TypeScript stays on 6.
@.claude/rules/voltis-versions-and-dependencies.md

### Module-scoped rules

Large framework modules additionally carry their own `CLAUDE.md` **inside the module directory** — deep, module-only conventions that load automatically when working on files in that subtree, deliberately NOT `@`-imported here so they cost nothing everywhere else. The rules above always apply in full; a module-scoped file only adds depth. Currently:

- `packages/voltis-framework/src/modules/Database/CLAUDE.md` — Database module internals: layering and the `CompiledStatement` seam, routing/sticky invariants, redaction guarantees, pool and validation invariants, the query builder's seam rules, the ORM and unit-of-work invariants (request-owned objects, what a transaction owns, the commit's shapes), the two-suite testing architecture, the TLS mapping with its live verification guard, and docs upkeep across the schema, query-builder and ORM clusters.
- `packages/voltis-framework/src/modules/Auth/CLAUDE.md` — Auth module internals, and the starter kit's `modules/Users/` built on it: where each concern lives and the one class that owns each table, the secrets rules, sign-in and the sessions-invalidated stamp, links and codes, the transaction and request-scope gate, signing in as another user, a change of email address, streams, configuration and boot checks, the error families and public surface, the two-suite testing architecture with the secrets sweep, and docs upkeep across `docs/auth/`.

A module-scoped `CLAUDE.md` is this repository's own: the framework's `files` list leaves out every `src/**/CLAUDE.md`, so none reaches an installed app.

### Guidance shipped to app builders

`packages/voltis-framework/agents/` (the entry `README.md`, and a rule file per area in `rules/`) and the starter's `packages/create-voltis/template/AGENTS.md` and `CLAUDE.md` are guidance for AI agents building an **app** with Voltis. They ship to users: the framework's package carries `agents/`, and a new app's `CLAUDE.md` imports it from `node_modules/voltis/agents/`. They are not instructions for work in this repository, even when a session here reads them or loads the template's `CLAUDE.md` while working in the template's folder: the rules above stay this repository's own. A change that alters an API, a convention or a command an app uses updates that guidance in the same change, as it does the docs (*AI guidance for app builders* in the documentation rules).

## Behavioral Guidelines

These guidelines bias toward caution over speed. For trivial tasks, use your own judgment.

### Read before you write
Before adding code in a file, read the file's exports, the immediate caller, and any obvious shared utilities.
If you don't understand why existing code is structured the way it is, ask before adding to it.
"Looks orthogonal to me" is the most dangerous phrase in this codebase.

### Tests should verify intent, not just behavior
Every test must encode WHY the behavior matters, not just WHAT it does.
A test like `expect(getUserName()).toBe('John')` is worthless if the function takes a hardcoded ID.
If you can't write a test that would fail when business logic changes, the function is wrong.

### Fail loud
If you can't be sure something worked, say so explicitly.
"Migration completed" is wrong if 30 records were skipped silently.
"Tests pass" is wrong if you skipped any.
"Feature works" is wrong if you didn't verify the edge case I asked about.
Default to surfacing uncertainty, not hiding it.
