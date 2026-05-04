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

@.claude/rules/code-quality-and-modern-ts-standards.md
@.claude/rules/voltis-architecture.md
@.claude/rules/voltis-coding-style.md
@.claude/rules/voltis-component-design.md
@.claude/rules/voltis-documentation.md
@.claude/rules/voltis-example-app-policy.md
@.claude/rules/voltis-framework-general-rules.md
@.claude/rules/voltis-internal-testing.md
@.claude/rules/voltis-module-pattern.md
@.claude/rules/voltis-naming-conventions.md
@.claude/rules/voltis-oop-framework-design.md
@.claude/rules/voltis-userland-app-structure.md
