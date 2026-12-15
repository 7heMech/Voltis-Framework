# Voltis

Voltis is a full-stack TypeScript framework for Bun. An app is a set of modules built on MVC and domain-driven design, with a Vue 3 front end in the same repository, and it comes with what a web app needs: routing and validation, PostgreSQL with a typed query builder and a unit of work, events, background jobs, mail, sessions, and sign-in.

> **Voltis is at `0.x`.** A minor release (`0.1` to `0.2`) may change an API in a way that breaks an app; a patch release never does. A new app asks for the patch releases of one minor, such as `~0.1.0`.

## Getting started

You need Bun 1.4.5 or a later 1.4 release, on Ubuntu Linux or macOS. Make an app with [`create-voltis`](https://www.npmjs.com/package/create-voltis), which installs this package as one of its dependencies:

```bash
bun create voltis my-app
```

```bash
cd my-app
```

```bash
bun run dev
```

Open `http://127.0.0.1:3000/`, and the welcome page shows. Signing people in needs a PostgreSQL 18 database; the app's own `README.md` says how to set it up.

## What it looks like

Each feature is a module the app finds as it starts. A route answers with a controller's action or a closure, and the container builds every class from its constructor's types, with no decorators:

```ts
// modules/Welcome/Interface/Routes/welcome.routes.ts
import type { Router } from 'voltis/http';

export function registerWelcomeRoutes(router: Router): void
{
    router.get('/data/hello', (context) =>
    {
        return context.response.json({ message: 'Hello from Voltis' });
    }).name('hello');
}
```

## Documentation

- **In the package:** `node_modules/voltis/docs/`, with `README.md` as the index, for the version installed.
- **On GitHub:** [the documentation](https://github.com/PointOneLabs/Voltis-Framework/tree/master/packages/voltis-framework/docs), starting with [Installation](https://github.com/PointOneLabs/Voltis-Framework/blob/master/packages/voltis-framework/docs/getting-started/installation.md) and the [Quick start](https://github.com/PointOneLabs/Voltis-Framework/blob/master/packages/voltis-framework/docs/getting-started/quick-start.md).

## For AI agents

The package ships guidance for AI coding agents in `node_modules/voltis/agents/`, and a new app's `AGENTS.md` and `CLAUDE.md` point an agent to it. It is updated with each release, so an agent reads the guidance for the version installed ([Building with AI agents](https://github.com/PointOneLabs/Voltis-Framework/blob/master/packages/voltis-framework/docs/getting-started/ai-agents.md)).

## Security

Report a vulnerability privately, as the [security policy](https://github.com/PointOneLabs/Voltis-Framework/blob/master/SECURITY.md) describes, and never in a public issue.

## Licence

Apache-2.0.
