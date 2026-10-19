# Voltis Architecture Rules

Voltis is built as a modular TypeScript framework.

## Core structure
- All framework source code lives under `src/modules`
- Each framework concern belongs to its own module
- Examples of modules: `Http`, `Database`, `Config`, `Domain`, `Application`, `Security`, `Server`, `System`, `Utilities`
- Do not place unrelated framework concerns into the wrong module
- Prefer extending an existing module before creating a new one, unless the concern is clearly separate

## Module boundaries
- Modules should remain focused and cohesive
- A module should expose a clean public API through its own `main.ts` when needed
- Internal implementation details should stay inside the module
- Avoid tight coupling between modules

## Responsibility rules
- `System` contains high-level application bootstrapping and framework orchestration
- `Http` contains request/response handling, HTTP kernel concerns, context objects, enums, and HTTP-specific abstractions
- `Server` contains concrete server management and server runtime responsibilities
- `Config` contains configuration loading and config access patterns
- `Database` contains database abstractions, migrations, and persistence-related concerns
- `Domain` contains the domain layer's pure bases (`Entity`, `AggregateRoot`, `ValueObject`, `DomainEvent`, `Identity`), exported via `voltis/domain`: no IO, and nothing from the persistence layer
- `Application` contains the application layer's bases, `Service` (application services) and `Handler` (action and query handlers), exported via `voltis/application`: constructor-free classes whose protected `commit()`, `transactional()`, `discard()`, `afterCommit()` and `clear()` reach the request's unit of work through `UnitOfWorkGateway`, as `Controller`, `Middleware` and `Command` do. It is the application LAYER, not the System module's `Application` class, which boots the app
- `Security` contains hashing, encryption, and security-specific utilities
- `Utilities` contains userland-facing, module-agnostic value primitives (`Result`, `ByteSize`), exported via `voltis/utilities` — see the section below

## The Utilities module (`voltis/utilities`)

`src/modules/Utilities` is the single home for **userland-facing, module-agnostic value primitives** — small, composable classes that complement the framework without belonging to any specific module. Current inhabitants: `Result` (typed success/failure returns), `ByteSize` (IEC byte-count factory), `StringLeafWalker` (prototype-safe per-leaf string transform over nested structures), `BracketKeyExpander` (bracket-notation key expansion into nested objects / arrays), `PromiseSettlement` (bounded waiting on a promise), and `PrototypeSafeJson` (prototype-safe JSON parsing and sanitising — the framework's one answer to JSON prototype pollution).

When adding a small helper, ask once: **"should this live in Utilities?"** It belongs there only when ALL of these hold:

- The semantics are module-agnostic — nothing HTTP-, database-, or logging-specific about what it *means* (its first consumer may well be one module; `ByteSize` arrived with `http.maxBodySize` but is just byte arithmetic).
- It is a pure value primitive: plain input/output, no DI registration, no global state, no framework lifecycle.
- It is deliberately public userland API, worth the surface it adds to `voltis/utilities`.
- A second consumer is plausible — another module or userland generally — not merely imaginable.

When any of these fail, the helper belongs inside its owning module and stays internal there. **Utilities are rare and intentional: most features add none.** Do not propose a new utility by default — flag the question only when the criteria above genuinely hold, and prefer "keep it module-internal now, promote later if a real second consumer appears".

Rules that follow:

- **One import path.** A utility lives only on `voltis/utilities` — never also re-exported from another module's `main.ts`.
- **One directory per utility.** Each utility lives in its own directory `Utilities/<Name>/` — the utility class at its root, an `Errors/` subdirectory for its typed errors, and any other source files it needs co-located (e.g. `Utilities/BracketKeyExpander/BracketKeyExpander.ts` + `Utilities/BracketKeyExpander/Errors/KeyExpansionError.ts`). This keeps a utility and its errors cohesive as the module grows. All current utilities follow this convention.
- Class-first like everything else; stateless static-method classes (`ByteSize`) are the canonical shape.
- Tests are module-local: `src/modules/Utilities/tests/Unit/<Name>.test.ts`.
- Every utility gets a docs page under `docs/utilities/` and an index entry — see the documentation rules.

## Design philosophy
- Prefer elegant, simple architecture over clever abstractions
- Prefer explicit code over magic
- Prefer maintainability over short-term convenience
- Write framework code in a Laravel-inspired style: readable, expressive, practical, and developer-friendly

## Using the Config module when adding new modules

The Config module is fully built and must be used when new modules or features introduce tuneable values:

- Any module with user-facing settings should read them from the config tree via `config('moduleName.*')` at runtime.
- Declare new env vars in `env.schema.ts` as `optional: true` (for module-specific vars) or with a `default` (for framework-wide vars).
- Module defaults belong in the module's `config()` hook, not hardcoded in classes.
- Never reach for `process.env` or `Bun.env` directly anywhere in the framework.
