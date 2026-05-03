# Voltis Internal Testing Rules

This rule applies only to **internal framework testing**, not userland testing.

Voltis internal tests are used to verify framework behaviour during development.

## Testing framework

- Use **Bun test runner** only
- Do not introduce additional testing libraries unless explicitly required
- Keep testing setup minimal and fast

## Testing location (module-local)

Tests must live inside their respective modules.

Structure:

src/modules/Http/tests/
src/modules/Database/tests/
src/modules/Security/tests/
src/modules/System/tests/

For sub-areas within a module:

src/modules/Http/tests/Routing/

### Naming rules

- Module and sub-module test directories must be **capitalized**
  - `Http`, `Routing`, `Database`
- Test files should match the component they test:
  - `DynamicRouteCompiler.test.ts`
  - `DynamicRouteMatcher.test.ts`

### Test file naming

All Voltis internal framework test files must use the `*.test.ts` naming format.

This naming convention must be used consistently across all module and sub-module test directories.

## Test structure

Within each module:

tests/
  Unit/
  Integration/

- `Unit/` → focused component tests
- `Integration/` → module-level interactions

Do not mix unit and integration tests in the same directory.

## Example structure

src/modules/Http/
  tests/
    Routing/
      Unit/
        DynamicRouteCompiler.test.ts
        DynamicRouteMatcher.test.ts
      Integration/
        RoutingFlow.test.ts

src/modules/System/
  tests/
    Unit/
    Integration/

## Testing module (internal helpers)

Voltis may include internal testing helpers under:

packages/voltis-framework/src/modules/Testing/Internal/

This is for:
- shared test utilities
- small helper functions
- framework-level test support

Feel free to extend or improve internal helpers.

Do not place actual module tests here.

## Test file design

- One test file per meaningful component or topic
- Avoid large, catch-all test files
- Keep tests grouped logically by feature or component

## Test execution (scripts)

Use simple package scripts for running tests.

The framework should support:

- running all framework tests
- running tests for a specific module
- running tests for a module including sub-modules
- running only a specific module (excluding sub-modules if needed)

Do not build a custom test runner or console abstraction.

## Happy paths, error paths, and edge cases

Tests should cover successful behaviour, failure scenarios, and edge cases.

Do not only test happy paths.

Where applicable, include tests for:
- valid, expected input (happy paths)
- invalid input
- missing data
- malformed data
- constraint violations
- unsupported cases
- edge cases (boundary values, unusual but valid inputs, extreme conditions)

Error and edge case tests should verify:
- correct error handling
- expected failure behaviour
- stability of the system under invalid or unexpected conditions
- consistent behaviour at boundaries and limits

A feature is not fully tested unless its success cases, failure cases, and edge cases are all covered.

## Default behaviour

During development:

- Do not automatically create new test files
- Do not aggressively modify tests during rapid iteration
- Do not interrupt development flow with unnecessary test generation

### Allowed behaviour

- update existing tests when relevant code changes
- fix broken tests during development
- keep tests in sync with implementation changes
- remove tests that are no longer valid or meaningful

### Test creation control

New tests should only be created when:

- explicitly requested by the user
- the user indicates a feature/module is ready for testing
- Feel free to suggest that a module or feature may need additional testing

### Development priority

Framework development comes first.

Testing should support development, not interrupt it.

Avoid over-focusing on testing during early or rapidly changing implementation phases.

## Timing

Testing should generally occur:

- after a feature or module reaches a stable state
- before considering the feature complete

Do not attempt to fully test unstable or incomplete designs.

## Design philosophy

Voltis internal testing should be:

- simple
- structured
- module-based
- easy to navigate
- low overhead
- aligned with framework architecture

Avoid:

- global test sprawl
- overly complex test systems
- premature abstraction
- mixing framework testing with userland concerns

## Usage of describe() and test() and best practices

You should focus on good test organisation with `describe()` to group tests. You should describe very clearly what is being tested and give a good description in `test()`. Test descriptions should read like English and not be vague.

Feel free to add examples in code comments for complex tests or where you think it would aid what is being tested. For example, showing a route which is being tested.

Keep tests readable and structured, not minimal or cryptic. Tests should read like documentation of how the component behaves.

Make sure to make the most of Buns test runner features when writing tests. On Buns test runner docs, follow the best practices there.

### Test failure diagnosis (Very important)

When a test fails, do not assume the test is wrong.

A failing test may indicate:
- the test is incorrect
- the implementation is incorrect
- the expected behaviour is unclear
- the feature design has changed and both code and test need review

Do not blindly modify a test just to make it pass.

Before changing a failing test, consider:
- whether the implementation contains a real bug
- whether the test still reflects the intended behaviour
- whether the expected result is actually correct
- whether the failure reveals a mismatch between design and implementation

Prefer diagnosing the cause of the failure before making changes.

Do not weaken assertions, remove coverage, or rewrite tests purely to force a passing result.

A passing test suite is only valuable if the tests still verify the correct behaviour.
