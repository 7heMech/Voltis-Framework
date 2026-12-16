# Security policy

## Reporting a vulnerability

Email **security@voltis.io**, or report it through GitHub: the **Report a vulnerability** button on the repository's [Security tab](https://github.com/PointOneLabs/Voltis-Framework/security) opens a report that only you and the maintainers can see.

Please do not open a public issue, pull request or discussion for a suspected vulnerability: a public report tells everyone about the problem before a fix exists.

Include what you can of:

- the version of `voltis`, the version of Bun, and the operating system;
- what an attacker could do;
- the steps, or a small app, that reproduce the problem.

We will reply within 5 days to confirm we have your report, and keep you informed while we work on a fix. Please give us the chance to release that fix before you make the detail public.

## Supported versions

Voltis is in its `0.x` releases. Security fixes are made to the latest release only, so the fix for a vulnerability is a new release to upgrade to.

## What to report here

- A vulnerability in the framework (`voltis`) or in the app `create-voltis` makes.
- A vulnerability in one of the framework's dependencies, when the way Voltis uses that dependency is what makes it exploitable. Otherwise, report it to the dependency's own project.

A question about keeping your own app secure is not a vulnerability report. The documentation's [Staying secure](./packages/voltis-framework/docs/security/staying-secure.md) page is the place to start.
