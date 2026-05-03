# Voltis Architecture Rules

Voltis is built as a modular TypeScript framework.

## Core structure
- All framework source code lives under `src/modules`
- Each framework concern belongs to its own module
- Examples of modules: `Http`, `Database`, `Config`, `Security`, `Server`, `System`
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
- `Security` contains hashing, encryption, and security-specific utilities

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
