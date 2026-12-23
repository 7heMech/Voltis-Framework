## Summary

<!-- What does this PR change and why? Keep it short — the diff covers the "what", focus on the "why". -->

## Release notes

<!-- One line for the GitHub release, in an app developer's words, or "None" for a change no app sees. A breaking change also says what an app changes. -->

## Checklist

- [ ] Tests added or updated where appropriate
  - [ ] Considered running `/test-suite-audit-voltis` (a local Claude Code skill, run from a fresh session) to audit this PR's test suite
- [ ] Documentation updated under `packages/voltis-framework/docs` (and `docs/README.md` index if structure changed)
- [ ] `apps/example-app/` and `packages/create-voltis/template/` each take this PR's framework changes where they apply: a new setting, a renamed API or a changed convention. They are kept up to date with the framework, not made the same as each other
- [ ] Claude rules under `.claude/rules/` updated if conventions or patterns changed
- [ ] AI guidance under `packages/voltis-framework/agents/` updated if an API, a convention, a command or a default an app uses changed
- [ ] Breaking change considered: a change that breaks something an app uses waits for the next minor release, and the release notes say what an app changes
- [ ] A new or updated dependency follows `.claude/rules/voltis-versions-and-dependencies.md`: declared exactly (or patch releases only, `~`, for a console-drawing package), with `bun audit` reporting nothing
- [ ] Security implications considered (input validation, auth, secrets, injection, minification safety)
- [ ] Built with `bun voltis build --minify` if changes touch DI registration, module discovery, exception dispatch, controllers, routing, or any reflection-adjacent feature

### Test commands

- [ ] `bun run typecheck` — TypeScript check (`tsc --noEmit`) over framework source and tests; the test runner itself never checks types
  - [ ] `bun run typecheck:declarations` — the tests, checked against the declaration files a release builds. Run it for a change to a type an application can reach
- [ ] `bun run test:full` — every test tier below in one run, slow cases and live tiers included, apart from the build smoke test. Needs the dev container's database.
- [ ] `bun run test:all` — full framework unit + integration suite
  - [ ] `bun run test:all:slow` — the slow-gated cases (`/run-ci` always runs the `:slow` variants)
- [ ] `bun run test:e2e:build` — e2e build smoke test
- [ ] `bun run check:release` — builds both packages and checks an app `create-voltis` makes from them. Run it for a change to the starter, `create-voltis`, the framework's `files` list or anything an installed app reads. Needs the network.
- [ ] `bun run test:feature:all` — feature test suite
  - [ ] `bun run test:feature:all:slow` — the slow-gated feature cases
- [ ] `bun run test:live` — every module's live tier in one run, against the dev container's `voltis_test` database. CI does not run the live tiers, so run this by hand, or the tier of each module the PR touches:
  - [ ] `bun run test:database:live` — the Database module against a real PostgreSQL server.
  - [ ] `bun run test:queue:live` — the queue with real worker and supervisor processes. Run it for a change to Queue or Job.
  - [ ] `bun run test:session:live` — the session's database driver and lock, and an app's session over a socket.
  - [ ] `bun run test:mail:live` — the SMTP driver against a mail server the tests start, and queued mail sent by real workers. Needs `openssl`.
  - [ ] `bun run test:auth:live` — signing in and out over a socket, links and codes, and auth mail sent by real workers.

<!-- voltis-pr-commands:start -->
> **Available PR commands**
>
> - `/run-ci` to run the full CI workflow for this PR
> - `/run-lint` to run `bun lint` for this PR
> - `/run-tsc-check` to run the TypeScript check for this PR
> - `/claude-review` to ask Claude to review this PR
> - `/claude-review-with-artifact` to run the Claude review and also upload its execution transcript as a run artifact (for debugging failed reviews — artifact expires after 2 days)
> - `/re-review` for a follow-up merge-readiness pass once you have acted on a review — it reads every prior Claude review, your thread replies, and what changed since, then answers whether anything left is wrong or expensive to reverse. Add a directive to steer it (e.g. `/re-review focus on security and correctness, blocking only`). Requires a prior `/claude-review`.
> - `/re-review-with-artifact` to run the re-review and also upload its execution transcript
<!-- voltis-pr-commands:end -->
