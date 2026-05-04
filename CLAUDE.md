# Voltis Framework

## British English

Use British English spelling in code (e.g. `colour`, `initialise`) except when interacting with external standards, protocols, APIs, or specifications. In those cases, always follow the official naming used by the standard (e.g. HTTP uses `Unauthorized`, not `Unauthorised`). Use British English in naming except where external standards, protocols, APIs, libraries, or specifications require official naming.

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

Always use the Conventional Commits format: `type(scope): short description` — where type is one of `feat`, `fix`, `refactor`, `chore`, `docs`, `style`, `test`, or `perf`. Keep the subject line under 82 characters and use imperative mood (e.g. "add" not "added").

## Context7

Use Context7 proactively whenever a task involves library or framework documentation, API references, code generation against a specific library, or setup and configuration steps. Do not wait to be asked — reach for Context7 as the first source of truth for any library-specific knowledge.

## Rules

The following rule files are automatically loaded and apply to all work in this project.

**Code quality & modern TypeScript standards** — TypeScript patterns, API design principles, and decision rules for modern idiomatic code.
@.claude/rules/code-quality-and-modern-ts-standards.md

**Architecture** — Module structure, boundaries, responsibility rules, and Config module usage.
@.claude/rules/voltis-architecture.md

**Coding style** — General style, Laravel-inspired conventions, object literals, and reference-first wiring.
@.claude/rules/voltis-coding-style.md

**Component design** — OOP-first component design, class ownership, preferred structure, and naming style.
@.claude/rules/voltis-component-design.md

**Documentation** — Documentation structure, writing style, timing rules, and index update responsibilities.
@.claude/rules/voltis-documentation.md

**Example app policy** — Purpose, structure rules, and commit discipline for `apps/example-app/`.
@.claude/rules/voltis-example-app-policy.md

**Framework general rules** — Imports, generics, naming conventions, exports, enums, TODOs, and Config usage.
@.claude/rules/voltis-framework-general-rules.md

**Internal testing** — Bun test runner usage, module-local test structure, coverage expectations, and timing rules.
@.claude/rules/voltis-internal-testing.md

**Module pattern** — Module organisation, DI registration via `FrameworkModule`, and public API export discipline.
@.claude/rules/voltis-module-pattern.md

**Naming conventions** — Class, method, function, variable, parameter, and boolean naming rules.
@.claude/rules/voltis-naming-conventions.md

**OOP & file design** — Class ownership, helper function rules, file structure, and Laravel-inspired hard rules.
@.claude/rules/voltis-oop-framework-design.md

**Userland app structure** — MVC+DDD hybrid layout, module structure, dependency direction, and import aliases.
@.claude/rules/voltis-userland-app-structure.md
