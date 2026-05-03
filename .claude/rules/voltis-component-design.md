# Voltis Component Design Rules

Voltis framework code should feel like framework components, not scripts.

The goal is to produce code that is:
- object-oriented
- clear
- elegant
- readable at scale
- practical
- easy to extend
- not over-abstracted
- Expressive like Laravel PHP internals

## Core design philosophy

When implementing a meaningful framework subsystem, prefer a real class that owns the workflow.

Example names:
- `DynamicRouteCompiler`
- `DynamicRouteMatcher`
- `RouteRegistrar`
- `MiddlewarePipeline`
- `ContainerResolver`
- `HttpKernel`

These should feel like intentional framework components with a clear public API and well-named private methods.

Do not treat complex framework features like procedural scripts hidden inside files.

## Preferred structure

For complex framework logic, prefer this shape (example):

- one clear class per main responsibility, could be 1-2 responsibilities at most
- one obvious public method when appropriate, such as:
  - `compile()`
  - `match()`
  - `register()`
  - `resolve()`
  - `handle()`
- several well-named private methods that break down the internal workflow

Example style:

- `DynamicRouteCompiler`
  - `compile()`
  - `insertEntry()`
  - `insertSegment()`
  - `buildRegexFallback()`
  - `createRegexPattern()`

- `DynamicRouteMatcher`
  - `findMatch()`
  - `matchNode()`
  - `matchStaticChild()`
  - `matchConstrainedChild()`
  - `matchParamChild()`
  - `matchWildcardChild()`
  - `matchGreedyChild()`

This is the preferred Voltis style.

## Ownership rule

If a class exists, it should own the important logic.

Do not generate code where:
- the class is only a wrapper
- the real workflow lives in top-level functions
- the class feels secondary to free functions in the file

Private workflow logic should usually be implemented as private methods on the class.

## Balance rule

Voltis should avoid both extremes:

### Avoid procedural script style
Do not implement major framework features as:
- one exported function
- many file-level helper functions
- thin classes with logic outside the class

### Avoid abstraction hell
Do not split logic into many tiny classes without strong justification.
Avoid creating excessive layers of wrappers, handlers, coordinators, builders, strategies, or adapters unless they solve a real design problem.

A feature should not become 100 tiny classes just to look "clean".

## Practical class design

Prefer:
- substantial classes when the responsibility is genuinely substantial
- private methods to break up large workflows
- extraction into a second class only when a distinct responsibility clearly emerges
- focused supporting classes only when they improve clarity, reuse, or separation of concerns
- A class should follow the SOLID principles when possible and if it makes sense

Do not extract classes prematurely.

A larger, well-structured class is often better than many tiny abstract classes.

## Helper functions

Small pure helper functions are allowed when they are genuinely utility-like.

Good examples:
- `escapeRegularExpression()`
- tiny normalization helpers
- simple immutable factories
- very small parsing helpers
- obvious stateless value utilities

These may remain file-level or live in dedicated utility files if they are truly small and generic. Helper functions
should be located in their own directory for good file organisation within the modules/framework core.

Helper functions must not contain the main behaviour of a framework subsystem.

## Class extraction rule

Only extract logic into a separate class when at least one of these is true:
- it has a clearly separate responsibility
- it is reusable across the framework
- the original class is becoming unclear due to mixed responsibilities
- the extracted unit becomes easier to understand as its own component

Do not extract solely to reduce line count.

## Naming style

Use names that make the code feel like a framework:

Prefer:
- `DynamicRouteCompiler`
- `DynamicRouteMatcher`
- `RouteRegistrar`
- `HttpKernel`
- `ContainerResolver`

Prefer method names that describe real workflow steps:
- `compile()`
- `findMatch()`
- `insertSegment()`
- `resolveParameter()`
- `runMiddlewareStack()`

Avoid vague names like:
- `doThing()`
- `processData()`
- `handleLogic()`
- `runHelper()`

## Voltis style target

Voltis code should feel:
- like Laravel-inspired framework internals
- class-oriented but not over-engineered
- elegant but practical
- modular but not fragmented
- expressive without being magical
- Follow expressive patterns from Laravel and Symfony PHP, get inspiration from here
- For a TypeScript example, NestJS follows a class-heavy design, OOP first TypeScript framework

When generating framework code, always aim for a framework component feel rather than a script feel.

Voltis follows a component-oriented OOP style where meaningful framework behaviour is owned by classes, not free-floating functions.
