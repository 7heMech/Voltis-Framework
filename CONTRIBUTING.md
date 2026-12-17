# Contributing to Voltis

Thanks for your interest in contributing to Voltis.

> **Runtime requirement:** Voltis is Bun-only. Node.js is not supported. Install [Bun](https://bun.sh) before working in this repository.

> **Development environment:** A ready-made containerised environment — Bun, Node and PostgreSQL 18 already configured — is the fastest way to get started, and saves installing any of it locally. See **[docker/README.md](./docker/README.md)**.

This document covers how the repository is structured and the conventions you should follow when working in it.

---

## Repository structure

Voltis is a monorepo containing the framework core, tooling, and a showcase application.

```
packages/
  voltis-framework/     — the framework core (publishable as the `voltis` package)
  create-voltis/        — the scaffolding CLI and canonical app template (publishable as `create-voltis`)
    template/           — canonical blueprint for a new Voltis app

apps/
  example-app/          — working showcase + development sandbox application

docker/                 — containerised development environment (see docker/README.md)
```

---

## Packages

### `packages/voltis-framework`

The Voltis framework core (publishable as the `voltis` npm package). All framework modules (HTTP, routing, middleware, etc.) live here.

### `packages/create-voltis`

The `create-voltis` command, which sets up a new app. Voltis requires **Bun** — Node.js is not supported. `bun create voltis my-app` runs the published command: it copies `packages/create-voltis/template/` into a new folder, writes its `.env`, installs its dependencies and sets its key. `--no-install` leaves the install and the key to you.

To run it from this repository, build the framework's file first, then run the command's entry from a folder outside the repository, naming that file with `--voltis`. Without it, the app asks for the version of `voltis` the command's own version names, which may not be on npm:

```bash
bun run build:package
cd ~/projects
bun <repository>/packages/create-voltis/bin/create-voltis.ts my-app --voltis <repository>/packages/voltis-framework/dist/voltis-*.tgz
```

The starter's ignore file is committed as `template/gitignore`, since a packed package leaves out a file named `.gitignore`. The command names the copy `.gitignore`.

The `template/` directory is the **canonical blueprint** for a Voltis application. It is the minimal, opinionated starting point that reflects the correct userland structure for a Voltis app. When the recommended app structure changes, the template is the first place to update.

---

## The example-app

`apps/example-app/` is a fully working Voltis application. It serves two purposes:

1. **Framework showcase** — demonstrates real, stable framework features and usage patterns in a production-style app structure.
2. **Development sandbox** — the primary environment for exercising and validating framework features during active development.

### Structure

The example-app must follow the same userland architecture defined in `packages/create-voltis/template/`. The template is the canonical blueprint; the example-app is a richer, populated expression of the same structure.

The userland structure also includes:

- `Interface/Commands/` for CLI commands owned by a module
- `Application/Jobs/` for queued/background work owned by a module
- `shared/Interface/Commands/` for shared cross-module CLI command base classes or shared commands
- `shared/Application/Jobs/` for shared cross-module job base classes or shared jobs

### What belongs in the example-app

- Working routes and pages that showcase framework features.
- Demo implementations of core framework concepts (routing, middleware, etc.).
- Feature demonstrations intended to be referenced or described in documentation.
- Test routes which make it easy to access and run through features, both HTTP routes and API

Feel free to use the example-app during development phases but, just don't commit local developer code. Think of the example app as a scratchpad/playground but, only stable demo code should be committed.

### What does not belong

- Throwaway or experimental code.
- Debug scaffolding that is not part of a stable feature.
- Temporary code that has not been cleaned up.

### Commit discipline

Only commit code that is stable and working. Temporary local changes must be cleaned up before committing or temporary local code must stay local.

### Relationship to documentation

Documentation code examples are written directly within the docs (`packages/voltis-framework/docs`). The example-app is not the default source for all documentation examples.

The example-app may be referenced in documentation as further reading or to point to a larger, working implementation when a concise inline example would not be sufficient.

---

## Versioning

`packages/voltis-framework` and `packages/create-voltis` are developed in the same monorepo. `create-voltis` keeps its major and minor equal to the framework's, and its patch number is its own: it is released with every new minor of the framework, and on its own when the starter or the command changes. A test holds the two versions together.

Voltis follows Semantic Versioning, and is on `0.x`: a patch release never breaks an app, and a minor release may, with its GitHub release notes saying what broke and what an app changes. There is no CHANGELOG file.

Each release is tagged `<package>@<version>` on the commit its file was built from, such as `voltis@0.1.0`, and each tag gets a GitHub release of its own, with that package's notes. The `voltis` release is the one marked latest.

The template's `package.json` names no version of `voltis`. It holds the placeholder `{{voltisVersion}}`, and the command writes `~<major>.<minor>.0` from its own version in its place, so a new app installs the newest patch release of the framework's minor.

`bun run build:package` builds the two files a release publishes, `voltis` into `packages/voltis-framework/dist/` and `create-voltis` into `packages/create-voltis/dist/`, and writes beside each a record of the commit it was built from and whether the package had uncommitted changes. Neither package is published from its folder. `bun run clean:package` removes both `dist/` folders.

`bun run check:release` builds the same two files, then uses them as a developer does: it installs `create-voltis` from its file, makes an app with it, installing `voltis` from its file, and in that app runs both type-checks, follows a framework class to its source as an editor does, runs `bun run build` and serves the built app in production, requesting its pages. It needs the network, for the app's other dependencies. A failed step names what it found, and the app is kept in the system's temporary folder.

`bun run release:status` shows what each package holds that no release has published: the commits on `master` since its newest `<package>@<version>` tag that change a file it ships. It also says whether the file in each `dist/` folder was built from that commit with no uncommitted changes, and names one to build again before it is published: one built from another commit, with uncommitted changes, or with no record. Give it a branch, tag or commit to read that instead (`bun run release:status my-branch`).

---

## Code style

All code must follow the conventions defined in `.claude/rules/`, which `CLAUDE.md` lists. Key points:

- TypeScript, class-oriented design for framework internals.
- Named exports only, no `export default`.
- British English spelling in code, except where external standards require otherwise.
- Descriptive naming — prefer clarity over brevity.

See the rules directory for full details.
