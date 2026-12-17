# Installation

A Voltis app is made with one command, `bun create voltis`, which copies the starter into a new folder and sets it up so that it runs. This page goes from nothing to a running app, then covers the editor, AI agents and versions.

---

## What you need

- **Bun 1.4.5, or a later 1.4 release.** Voltis runs on Bun, and Node.js is not supported. Install it from [bun.sh](https://bun.sh). An older Bun is refused when the app boots ([The Bun version](./running-your-app.md#the-bun-version)).
- **Ubuntu Linux or macOS,** on the machine itself or in a container.
- **PostgreSQL 18 or later,** once the app signs people in or keeps data. A new app's welcome page runs without one, so it can wait.

---

## Make an app

```bash
bun create voltis my-app
```

Run with no name, it asks for one. A name starts with a letter or a digit and holds only the letters a to z, digits, `-`, `_` and `.`; it is the new folder's name, and the app's name in its `.env` and its `package.json`.

The command:

1. **Copies the starter** into `my-app/`, a new folder or an empty one. A folder that holds anything is refused, so nothing of yours is overwritten.
2. **Writes `.env`** from `.env.example`, with the app's name in it.
3. **Installs the dependencies** with `bun install`.
4. **Sets the app's key,** `APP_KEY`, in `.env` with `bun voltis key:generate`.
5. **Prints what to run next.** When git is installed and the new folder is not inside a repository already, it suggests `git init`. It never runs git itself.

The new app's `package.json` asks for the patch releases of the Voltis minor the command belongs to, such as `"voltis": "~0.1.0"`, so it installs the newest `0.1.x` on the day it is made.

### Options

| Option | What it does |
| --- | --- |
| `--no-install` | Copies the starter and writes `.env`, and leaves the install and the key to you: run `bun install`, then `bun voltis key:generate`, in the app's folder. |
| `--help` | Shows every option. |
| `--version` | Shows the version of `create-voltis`. |

---

## Start it

```bash
cd my-app
```

```bash
bun run dev
```

`bun run dev` runs the server and Vite's development server together, and prints the address to open:

```
The application is at http://127.0.0.1:3000/. The address Vite prints is its own, for the front-end files: open the application's.
```

Open it, and the welcome page shows. A change to a server file restarts the server and reloads the page, and a change to a Vue file updates the page in place. [Running your app](./running-your-app.md) covers development and production in full, and the [Quick start](./quick-start.md) adds a first page of your own.

**The app listens on `127.0.0.1:3000`,** this machine only. In a container, set `APP_HOSTNAME=0.0.0.0` in `.env`, so the server can be reached from outside the container ([`voltis dev` — In a container, and on macOS](../console/dev.md#in-a-container-and-on-macos)).

**Signing in needs a database.** The starter kit's pages for signing up and signing in open without one, and list what is left to set up. Point `.env` at a PostgreSQL database, then install the tables ([Authentication quick start](../auth/quick-start.md)):

```bash
bun voltis session:install-table
```

```bash
bun voltis users:install
```

---

## Your editor

- **Open the app's folder** in an editor with TypeScript support. The app's `tsconfig.json` names its two type-checks, one for the server's code and one for the browser's, so the editor gives each file the settings of the one that holds it.
- **Add your editor's Vue support** for the `.vue` files, such as the *Vue (Official)* extension in Visual Studio Code.
- **Check the types from the terminal too,** since Bun runs code without checking them: `bun run typecheck:server` for the server, `bun run typecheck:resources` for the front end ([Type-checking](./running-your-app.md#type-checking)).

---

## AI agents

A new app carries `AGENTS.md` and `CLAUDE.md`, which point an AI coding agent to the guidance that ships with Voltis, in `node_modules/voltis/agents/`, and to the docs, in `node_modules/voltis/docs/`. Both are updated with each release of `voltis`, so an agent reads the guidance and the docs for the version the app has installed. [Building with AI agents](./ai-agents.md) says how each tool picks them up.

---

## Versions

Voltis follows [Semantic Versioning](https://semver.org). While its version is `0.x`, a minor release (`0.1` to `0.2`) may change an API in a way that breaks an app, and a patch release (`0.1.2` to `0.1.3`) never does.

- **A patch release** is taken with `bun update voltis`, within the range the app's `package.json` names.
- **A new minor release** is a change you make on purpose: set the range to the new minor in `package.json` (`"voltis": "~0.2.0"`), run `bun install`, and read the release's notes on the [GitHub releases page](https://github.com/PointOneLabs/Voltis-Framework/releases) for what changed. Check the app's Bun against the range the new version supports ([The Bun version](./running-your-app.md#the-bun-version)).
- **`create-voltis` follows the framework's minor releases,** so `bun create voltis` always makes an app on the newest minor.
- **A new app's Vue, Vite and TypeScript packages are pinned** to the versions Voltis is tested with, listed in [The front end — Supported versions](../frontend/index.md#supported-versions). Check that list before changing one.

---

## Related

- [Quick start](./quick-start.md) — from the first run to a page of your own.
- [Running your app](./running-your-app.md) — developing with `bun run dev`, and building and running in production.
- [Project structure](./project-structure.md) — every folder and file a new app holds.
- [Building with AI agents](./ai-agents.md) — how an AI agent finds the guidance and the docs.
- [Authentication quick start](../auth/quick-start.md) — the database and the tables signing in needs.
