# Voltis Naming Conventions

Naming in Voltis must be expressive, explicit, and readable.
Code should be understandable without relying on comments.

Code comments are ok to use but, only when explaining complex areas which are not immediately clear, self-documenting code over comments is best to aim for where possible. A longer multi-line or block JSDoc comment is acceptable when that extra detail is genuinely valuable and would be awkward to infer from the code alone — keep those rare and purposeful, not habitual.

## Core principle

Prefer clarity over brevity.

Names should clearly describe:
- what something is
- what it does
- when it is used

Avoid vague or generic naming.

## Class naming

Classes represent meaningful framework components or responsibilities.

Use:
- nouns or noun phrases
- clear, descriptive names

Examples:
- `DynamicRouteCompiler`
- `DynamicRouteMatcher`
- `RouteRegistrar`
- `HttpKernel`
- `ServerManager`
- `ContainerResolver`

Avoid:
- `Helper`
- `Utils`
- `Manager` (unless it genuinely manages something)
- `Processor`
- `Handler` (unless very clearly defined)

A class name should make its purpose obvious without reading its implementation.

## Method naming

Methods should describe a clear action.

Use:
- verbs or verb phrases
- specific, intention-revealing names

Examples:
- `compileRoutes()`
- `findMatch()`
- `insertSegment()`
- `resolveParameter()`
- `buildRegexPattern()`
- `runMiddlewareStack()`

Avoid:
- `handle()`
- `process()`
- `doWork()`
- `executeLogic()`

Method names should describe *what* happens, not hide it. Unless, a method name is good for expressiveness and the context is clear where process() or handle() is already being used.

## Private methods

Private methods should describe internal workflow steps clearly.

Examples:
- `matchStaticChild()`
- `matchParamChild()`
- `buildFallbackPattern()`
- `normalizePathSegments()`

Private methods should make the class read like a sequence of understandable steps.

## Function naming

Functions (when used) must be:
- small
- pure
- utility-focused

Use clear, descriptive names:
- `escapeRegularExpression()`
- `normalizePath()`
- `isValidHttpMethod()`

Avoid vague names:
- `format()`
- `helper()`
- `utilFunction()`

## Variable naming

Variables should describe their meaning, not their type.

Use:
- `routeEntries`
- `currentSegment`
- `matchedRoute`
- `requestContext`

Avoid:
- `data`
- `value`
- `item`
- `obj`
- `temp`

Short names are only acceptable in very small, obvious scopes.

## Parameter naming

Method and function parameters follow the same clarity-over-brevity rule as variables.

Always use the full descriptive name. Never abbreviate a parameter just because it is common in the ecosystem.

Use:
- `context` not `ctx`
- `request` not `req`
- `response` not `res`
- `router` not `r`

These abbreviations are common in frameworks like Express and Koa but are not acceptable in Voltis.
The parameter name must match the terminology used consistently across the codebase.

## Boolean naming

Booleans should read naturally as true/false statements. Human readable.

Use:
- `isDynamic`
- `hasParameters`
- `shouldFallback`
- `isGreedyMatch`

Avoid:
- `flag`
- `check`
- `value`

## Naming consistency

- Use consistent terminology across the framework
- Do not rename the same concept in different places
- If something is called `Route`, do not also call it `Endpoint` elsewhere

Consistency is more important than perfection.

## Comments vs naming

Prefer better naming over comments.

Do not rely on comments to explain poorly named code.

Only add comments when:
- the intent is not obvious
- there is non-trivial reasoning
- there is important context not visible in code

## Voltis naming style

Voltis naming should feel:
- explicit
- structured
- predictable
- framework-like
- Laravel-inspired

Code should read like a system of well-defined components, not a collection of generic utilities.
