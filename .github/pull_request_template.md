## Summary

<!-- What does this PR change and why? Keep it short — the diff covers the "what", focus on the "why". -->

## Checklist

- [ ] Tests added or updated where appropriate
  - [ ] Considered running `/test-suite-audit-voltis` (a local Claude Code skill, run from a fresh session) to audit this PR's test suite
- [ ] Documentation updated under `packages/voltis-framework/docs` (and `docs/README.md` index if structure changed)
- [ ] `apps/example-app/` and `packages/create-voltis/template/` are in sync where applicable
- [ ] Claude rules under `.claude/rules/` updated if conventions or patterns changed
- [ ] Security implications considered (input validation, auth, secrets, injection, minification safety)
- [ ] Built with `bun voltis build --minify` if changes touch DI registration, module discovery, exception dispatch, controllers, routing, or any reflection-adjacent feature

### Test commands

- [ ] `bun run typecheck` — TypeScript check (`tsc --noEmit`) over framework source and tests; the test runner itself never checks types
- [ ] `bun run test:all` — full framework unit + integration suite
  - [ ] `bun run test:all:slow` — the slow-gated cases (`/run-ci` always runs the `:slow` variants)
- [ ] `bun run test:e2e:build` — e2e build smoke test
- [ ] `bun run test:feature:all` — feature test suite
  - [ ] `bun run test:feature:all:slow` — the slow-gated feature cases
- [ ] `bun run test:live` — every module's live tier below in one run, six files at once, against the dev container's `voltis_test` (manual). Or run the tier of each module the PR touches:
  - [ ] `bun run test:database:live` — the live database tier against the dev container's `voltis_test` (manual, run from the host or inside the container when the PR touches `src/modules/Database/`; not in CI until VOLT-447)
  - [ ] `bun run test:queue:live` — the queue's live tier against the same `voltis_test`, with real worker and supervisor processes (manual, when the PR touches `src/modules/Queue/`, `src/modules/Job/` or the Database seams they use; not in CI until VOLT-447)
  - [ ] `bun run test:session:live` — the session's live tier against the same `voltis_test`: the database driver, saves racing each other, the lock, the table install, and a real app's session over a socket (manual, when the PR touches `src/modules/Session/`, the HTTP kernel's finalise step or the Database seams the session uses; not in CI until VOLT-447)
  - [ ] `bun run test:mail:live` — the mail live tier: the SMTP driver against a mail server the tests start on `127.0.0.1` with a throwaway certificate (needs `openssl`); and, against the same `voltis_test`, queued mail sent by real worker processes, the mail history and its table, and the minified build (manual, against the dev container, when the PR touches `src/modules/Mail/`, the view pass a mail is rendered with, or the Queue, Job and Database seams the mail module uses; not in CI until VOLT-447)
  - [ ] `bun run test:auth:live` — the auth live tier against the same `voltis_test`: sign-up, sign-in and sign-out over a socket, links and codes used at once by many requests, the change of email address, signing in as another user, streams ended from another process, auth mail sent by real workers through a mail server the tests start on `127.0.0.1`, and the minified build (manual, against the dev container, when the PR touches `src/modules/Auth/`, the CSRF check, or the Session, Mail, Queue and Database seams auth uses; not in CI until VOLT-447)

<!-- voltis-pr-commands:start -->
> **Available PR commands**
>
> - `/run-ci` to run the full CI workflow for this PR
> - `/run-eslint` to run ESLint for this PR
> - `/run-tsc-check` to run the TypeScript check for this PR
> - `/claude-review` to ask Claude to review this PR
> - `/claude-review-with-artifact` to run the Claude review and also upload its execution transcript as a run artifact (for debugging failed reviews — artifact expires after 2 days)
> - `/re-review` for a follow-up merge-readiness pass once you have acted on a review — it reads every prior Claude review, your thread replies, and what changed since, then answers whether anything left is wrong or expensive to reverse. Add a directive to steer it (e.g. `/re-review focus on security and correctness, blocking only`). Requires a prior `/claude-review`.
> - `/re-review-with-artifact` to run the re-review and also upload its execution transcript
<!-- voltis-pr-commands:end -->
