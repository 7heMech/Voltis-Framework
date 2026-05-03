# Voltis OOP and File Design Rules

Voltis is an object-oriented TypeScript framework.
For framework internals, prefer class-based design over procedural or function-heavy files.
Helper functions are ok but, they need to be pure helpers.

## Core rule

When implementing complex framework features, the primary logic must live inside classes.

Do not structure complex subsystems as:
- one exported function with many private helper functions below it
- one small exported class with most real logic outside the class
- procedural files that act as pseudo-classes using free functions
- large files composed mainly of top-level helper functions

This pattern is not allowed for core framework features.

## What counts as a complex framework feature

Treat the following as class-oriented by default:
- route compilation
- route registration
- dynamic route parsing
- middleware pipelines
- request/response orchestration
- container resolution
- module bootstrapping
- server lifecycle management
- configuration loading
- validation pipelines
- database query or schema orchestration

If a feature has meaningful state, multiple steps, internal workflow, or may grow over time, it should be implemented as a class or a small set of collaborating classes.

## Class ownership rule

If a file contains a class, the class must own the logic.

Do not create a file where:
- the class is only a thin wrapper
- the main behavior is implemented in top-level functions outside the class
- large private workflow logic is placed in non-class helper functions

Private logic should usually be implemented as private methods on the class.

## Helper function rule

Small helper functions are allowed only when they are:
- tiny
- pure
- obvious
- low-level
- not central to the feature's main workflow

Examples of acceptable helper functions:
- trivial string normalization
- small value checks
- tiny mapping functions
- very small pure parsers
- Global functions which are used everywhere and act as a small helper to make life easier

If a helper contains meaningful business or framework logic, it should become:
- a private class method, or
- a dedicated collaborating class

## File structure rule

Each file should have a clear primary owner.

Preferred:
- one meaningful class per file
- related private methods inside that class
- clear public API
- internal workflow contained within the class

Avoid:
- many top-level functions in a core framework file
- mixing exported classes with large non-exported procedural helpers
- files that feel like namespaces of functions instead of framework objects

## Design preference

For Voltis, prefer:
- object-oriented design
- explicit classes
- private methods over hidden top-level helpers
- clear ownership of behavior
- extensible architecture
- readable framework internals

Do not default to function-first design for major framework features.

## Framework style alignment

Voltis should feel:
- elegant
- modular
- Laravel-inspired (this is super important to follow)
- class-oriented
- readable at scale
- easy to extend and maintain

Code that is technically valid but architecturally misaligned with this style should be rejected.

## Decision rule

Before generating code, ask:

1. Is this a small pure helper?
   - If yes, a function may be acceptable.

2. Is this a complex subsystem or workflow?
   - If yes, implement it as a class or collaborating classes.

3. Does the file contain a class?
   - If yes, the class must contain the real logic, not just wrap external helper functions.

When in doubt, prefer class-based design for framework internals.

# Laravel Inspiration

Voltis is meant to feel:
- Laravel-like
- Object-oriented
- Extensible
- Readable at scale
- Easy to navigate mentally
- Be expressive and elegant in its syntax

# Voltis Hard Rules

- Do not implement major framework features as exported functions with many helper functions.
- Do not create thin classes that delegate most logic to top-level file functions.
- For complex framework internals, prefer classes with private methods.
- If a file contains a class, the class must own the behaviour.
- Keep top-level helper functions minimal, rare, and truly low-level.
- Route compilers, registrars, resolvers, kernels, pipelines, and managers must be class-oriented.
- Voltis framework must follow a more intentional, object-oriented code style.
