# Voltis Example App Policy

The `apps/example-app/` directory has two roles:

1. **Development sandbox** — the primary environment for testing framework features during active development.
2. **Framework showcase** — a production-style working app that demonstrates real Voltis usage patterns and features.

Both roles are equally valid. The example-app must serve both.

## What `example-app` is

- A fully working Voltis application, structured as a real userland app.
- A place to exercise and validate framework features as they are built.
- A showcase of how a Voltis app is meant to look and behave.
- A reference developers can run locally to see the framework in action.
- The example-app may contain test routes which make it easy to access and run through framework features.

## What `example-app` is not

- A dump for throwaway or experimental code.
- A collection of half-finished features or debug scaffolding.
- The primary source of code examples for documentation (docs maintain their own focused examples).

## Structure rule

`apps/example-app/` must always follow the same userland architecture as `packages/create-voltis/template/`.

The template is the **canonical blueprint**. The example-app is a populated expression of the same structure.

When the template structure changes, the example-app directory layout must be updated to match.

## Configuration

The example-app's `config/*.ts` files are its own. Each one names every setting the template's file of the same name does, so a setting added to the framework reaches both apps, and sets the values that suit what the app shows: a demo may turn a feature on, or name a cookie, a connection or a mailer the template does not.

The template's files are what a new app starts from, so each framework module's `Shipped<Module>Config` test pins them: every optional setting written out at the framework's default, and the safe choice wherever a setting has one.

`System/tests/Unit/ShippedConfigSettings.test.ts` checks the names. Nothing compares the two apps' values, so never change the example-app's config, or cut a demo back, to match the template.

## Commit discipline

- Only commit code that is stable and working.
- Test routes and demo pages are allowed and encouraged — they are part of the showcase.
- Temporary local debug code must be removed before committing or stay local for the developer to use.

## Relationship to documentation

- Documentation code examples are written inline within the docs themselves.
- The example-app can be referenced in documentation as further reading or to point to a larger, working implementation.
- The example-app is **not** the primary source for all documentation examples.

## Canonical blueprint

`packages/create-voltis/template/` is the single source of truth for what a new Voltis app looks like.

The example-app must reflect that same structure, populated with real working examples.
