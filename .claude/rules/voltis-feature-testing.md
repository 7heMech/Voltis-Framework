# Voltis Feature Testing Rules

Feature tests are the framework's **top test tier**, above Unit and Integration. They are **black-box**: they boot the assembled framework through its public API and drive it from the outside — a real HTTP request in, a real `HttpResponse` out; a real `Application.boot()` over a mock app — asserting the framework's **external surface**, not any one module's internals.

Companion to [Internal testing](./voltis-internal-testing.md) — read that for Unit/Integration structure, fixtures, and runner conventions.

## Why feature tests are global

A feature test crosses Http, System, Container, Server and ExceptionHandling at once and is owned by **none** of them — filing it under a single module would misrepresent its scope. Unit and Integration stay module-local (they test a module's own internals or collaborators); only the feature tier is global.

## Location

- All feature tests live in `packages/voltis-framework/tests/Feature/` — a top-level root, **sibling to `src/`**.
- **Never** inside a module's `tests/`, and **never** in `src/modules/Testing/Internal/` (that is source/helper code, not a test root).
- Standard `*.test.ts` file names.

## Structure — group by surface

Inside `Feature/`, group by the **framework surface** a test exercises (capitalised, like other category dirs), not by the internal modules it happens to touch. File each test under its primary surface.

```
packages/voltis-framework/
  src/                              ← source + module-local Unit/Integration
  tests/
    Feature/
      Http/
        RequestLifecycle.test.ts    ← request in → HttpResponse out, full stack
      Boot/
        KernelBoot.test.ts          ← Application.boot() over a mock app
      fixtures/
        minimal-app/                ← a coherent, bootable mock app
```

## Entry-point discipline

Drive the framework the way a consumer does — `Application.boot()`, real requests — **not** by constructing internal classes. Reaching into internals turns a feature test back into an integration test; public-surface entry is what makes it a feature test.

## Fixtures

- Feature tests own their bootable-app fixtures **locally** in `tests/Feature/fixtures/` — a coherent, complete mock app (the shape of `System/tests/fixtures/app/`).
- **Do not cross-import another module's `tests/fixtures/`.** Those are private fragments tuned for that module's own tests — they are not bootable apps, and coupling to them gives one fixture two masters and breaks both suites on change.
- Share genuinely reusable material through `src/modules/Testing/Internal/` — the sanctioned shared location — never by importing across module test directories.

## Integration vs Feature

| | Integration (module-local) | Feature (global) |
|---|---|---|
| About | one module's collaborators | the assembled framework |
| Viewpoint | white-box | black-box, external surface |
| Entry | construct the module's classes | `Application.boot()` + real request |
| Home | `modules/<M>/tests/Integration/` | `tests/Feature/` |

Quick test: **construct classes directly and assert a module's collaboration → Integration; boot the framework and drive it from outside → Feature.**

## Running

`bun run test:feature:all` runs the suite (placeholder until the first feature tests land). Note: the existing `test:all` targets `src/` only, so it does **not** include `tests/Feature/` — run feature tests via their own command.
