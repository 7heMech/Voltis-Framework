# Serve and production

How the CLI dispatches in development, how `serve` runs the HTTP server, and how the same commands work from a compiled production bundle.

## `voltis serve`

```bash
bun voltis serve        # also the app's `dev` script
```

Boots the application, binds the HTTP server, and prints the startup summary:

```
╭─ Voltis ────────────────────────────────╮
│   Local     http://0.0.0.0:8080/        │
│   Env       development                 │
│   Version   voltis 0.0.0 · bun 1.3.14   │
│   Press Ctrl+C to stop                  │
╰─────────────────────────────────────────╯
```

Serve is the one command that calls `Application.run()` — every other command boots the app but never binds a socket. Ctrl+C triggers the framework's [graceful shutdown](../system/shutdown.md).

## The two dispatch tiers

`bin/voltis` routes every invocation through one of two tiers:

- **Bootless** — `build`, `compile`, `key:generate`, `key:rotate`, and the `create:*` generators run with no config, no `.env`, and no `Application` at all. This is what lets `voltis build` run in CI and `key:generate` run before the app is even bootable. Bootless commands dispatch before the command manifest is even compiled, so a broken userland command declaration (a duplicate name, a non-literal signature) can never block the recovery tier.
- **Application** — `serve` and every userland command boot the app first (config, container, modules), then dispatch. Run these from inside a project directory; outside one, the CLI explains rather than guessing.

Bare `voltis`, `voltis list`, and `--help` render entirely from the command manifest — your command classes are never loaded or instantiated just to be listed.

## Commands in production bundles

`voltis build` produces a single `dist/main.compiled.js` whose entry is **argv-aware**:

```bash
bun dist/main.compiled.js                          # no arguments → serve
bun dist/main.compiled.js calendar:sync --dry-run  # dispatch a command
bun dist/main.compiled.js key:rotate --force       # deploy-time rotation
```

Two build-time artefacts make this work:

- **The command manifest is embedded** in the bundle, so discovery, listing, and dispatch need no source tree and no filesystem scan. A bundle built by an older wrapper that lacks the embedded manifest never falls back to scanning (the source tree is not deployed beside it): it logs a loud warning at dispatch, and running a userland command explains that commands are unavailable until the app is rebuilt with a current `voltis build`.
- **The console UX libraries** (`ora`, `cli-progress`, `listr2`, `@clack/prompts`, `figlet`) are marked external and are not installed in production. Spinners, progress bars, and task lists [degrade to plain lines](./output.md#degradation); prompts follow [non-interactive semantics](./prompts.md#non-interactive-runs-never-hang) — which production command usage (deploy scripts, `--force` flags) is anyway.

The build pipeline itself — `voltis compile`, `voltis build`, `--minify`, what must ship next to `dist/` — is covered in [Production builds](../deployment/production-builds.md).

## Boot logs and command output

Booting an application narrates (module discovery, dependency-graph validation, route compilation). That narrative belongs on the terminal when you are *watching a server start* — and not in the middle of a one-shot command's output, where it would bury the result and contaminate piped stdout.

The console channel resolves this with a per-run policy:

- **One-shot commands** cap the console log transport at warnings by default — the command's own output is all you see, while failures stay visible.
- `-v` restores the INFO boot narrative; `-vv` and above restore everything.
- `--quiet` tightens the cap to errors only.
- **`serve` is the exception** — the terminal is the dev server console, so the full narrative always shows.

File log transports are never capped: the complete boot narrative always lands in the log files regardless of what the terminal shows.

## Programmatic entry points

The argv-aware entry (`main.ts` in your app, and the compiled bundle) is three calls on the `Application`:

```ts
const consoleArgumentVector = argumentVector.length > 0 ? argumentVector : ['serve'];

await app.bootForCommand(consoleArgumentVector);                  // boot + the log policy above
const exitCode = await app.handleCommand(consoleArgumentVector);  // dispatch argv → exit code
process.exit(exitCode);
```

`bootForCommand(argv)` is `boot()` plus the console log policy; plain HTTP entry points keep calling `boot()`. For invoking commands from *inside* the running app, see [`callCommand`](./commands.md#calling-commands-from-application-code).

---

## Related

- [Production builds](../deployment/production-builds.md) — the `build` / `compile` commands and everything a deployed bundle needs.
- [Config and env in production](../deployment/config-and-env-in-production.md) — the files that must ship alongside `dist/`.
- [Output](./output.md#degradation) — exactly how each UX component behaves without its library.
- [Application boot](../system/application-boot.md) — what the boot narrative is narrating.
- [Graceful shutdown](../system/shutdown.md) — what Ctrl+C on `serve` actually does.
