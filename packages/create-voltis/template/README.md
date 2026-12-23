# Your Voltis app

A new Voltis application: a TypeScript server on Bun, with a Vue front end built by Vite, and a starter kit for signing people in.

The documentation is at [voltis.io/docs](https://voltis.io/docs/), and the copy for the version your app uses is in `node_modules/voltis/docs/`.

## How it is laid out

```tree
main.ts               ← the entry point: serves the app, or runs a console command
bootstrap/            ← creates the app and its kernels
config/               ← every setting, one file per area
database/
  migrations/         ← your app's migrations: a basic stand-in until full migrations land
env.schema.ts         ← the environment variables the app reads, checked when it starts
modules/              ← one folder per feature
  Welcome/            ← the front page
  Users/              ← the starter kit for signing people in
shared/               ← what every module shares
public/               ← files served as they are, such as the favicon
storage/              ← files the app writes as it runs, such as logs
vite.config.ts        ← the front end's build
…                     ← package.json, .env.example, the TypeScript settings, and AGENTS.md and
                        CLAUDE.md, which point AI agents to Voltis's guidance
```

- **`modules/`** holds one folder per feature, with everything the feature owns inside it, in layers: `Domain/` for its business rules, `Application/` for what it does, `Infrastructure/` for its tables and the other systems it talks to, `Interface/` for its routes, controllers and commands, and `resources/` for its Vue pages. A feature uses only the layers it needs. The app finds each module when it starts, so adding one never means editing a central list.
  - **`Welcome/`** is the front page, a Vue page that reads its data from the server.
  - **`Users/`** is the starter kit: the pages and routes for signing up, signing in and out, verifying an email address, resetting a forgotten password, and changing a password or an email address.
- **`shared/`** is what every module shares: the base classes, the middleware groups, the Vue application's shell, its router and its client.
- **`config/`** holds every setting, one file per area, each written out with its default. Keep every file, even for a feature you do not use yet: the app reads them all when it starts, and does not start if one is missing.

The documentation's [Project structure](https://voltis.io/docs/getting-started/project-structure) and [Module structure](https://voltis.io/docs/architecture/module-structure) pages go through each folder in full.

## Running it

`bun create voltis` has installed the dependencies, written `.env` from `.env.example` and set the app's key in it, so the app is ready to start:

```bash
bun run dev
```

If you made the app with `--no-install`, run `bun install` and `bun voltis key:generate` first.

`bun run dev` starts the server and Vite's development server together, restarts the server when you change its code, and reloads the page. Open the address it prints, `http://127.0.0.1:3000` unless `.env` sets another, to see the welcome page.

Signing in needs a Postgres database. Point `.env` at one, with `DB_URL` or the `DB_*` settings, then install the tables:

```bash
bun voltis session:install-table
bun voltis users:install
```

Until they are installed, the sign-in page lists what is left to set up, in development.

Those commands are the starting point. After them, your app's own tables, and any column you add to the users table, are created and changed by its migrations, plain SQL files in `database/migrations/`. This is a basic stand-in until full migrations land in a later release, not what they will be: they will replace it. This runs the migrations that have not run on the database yet, and the folder's [README](./database/migrations/README.md) says how to write them:

```bash
bun voltis db:migrate
```

| Script | What it does |
| --- | --- |
| `bun run dev` | The server and the front end, for development |
| `bun run build` | A production build: the front end into `public/build/`, and the server into `dist/` |
| `bun run start` | Runs the production build, `dist/main.compiled.js` |
| `bun run typecheck:server` | Checks the server's types, which running the app does not |
| `bun run typecheck:resources` | Checks the front end's types, which a build does not |

## Where to read next

In the [Voltis documentation](https://voltis.io/docs/):

- **Getting started — [Quick start](https://voltis.io/docs/getting-started/quick-start)** and **[Project structure](https://voltis.io/docs/getting-started/project-structure)**, for the app as a whole.
- **Authentication — [Quick start](https://voltis.io/docs/auth/quick-start)**, for signing people in, and **[The starter kit](https://voltis.io/docs/auth/starter-kit)**, for what `modules/Users/` holds and how to make it your own.
- **The front end — [Building with Vue](https://voltis.io/docs/frontend/building-with-vue)**, for how the pages are built.
- **Deployment — [Config and env in production](https://voltis.io/docs/deployment/config-and-env-in-production)**, the checklist for running the app in production.
- **Security — [Staying secure](https://voltis.io/docs/security/staying-secure)**, quick tips for keeping the app secure.

## Before you launch

Every place below is marked in the code with `TODO (before launch)`. Search the app for it, and work through each:

- [ ] **Replace the welcome page** (`modules/Welcome/resources/pages/Welcome.vue`) with your own front page.
- [ ] **Set the environment where the app runs:** `APP_ENV=production`, `APP_DEBUG=false`, `APP_URL` to the app's `https` address, and `APP_HASH_PEPPER` to a long random value, kept as a secret, before the first password is stored.
- [ ] **Name the session cookie `__Host-user_session`** in production (`config/session.ts`), so no other subdomain can plant one.
- [ ] **Set a real mailer:** `MAIL_MAILER`, the mail server's settings, and `MAIL_FROM_ADDRESS` on your own domain (`config/mail.ts`). A new app's mailer writes each email to the log and sends nothing.
- [ ] **List your app's address** in `config/cors.ts`, and its hosts in `TRUSTED_HOSTS` (`config/http.ts`).
- [ ] **Use `bootCheck: 'require'`** in production (`config/database.ts`), so a server that cannot reach its database does not start.
- [ ] **Reword the starter kit's pages and emails** for your app (`modules/Users/resources/pages/` and `modules/Users/Application/Mail/`).
- [ ] **Delete the set-up guide** once sign-in is set up. A production build holds none of it, and its route is registered outside production only, so nothing of it reaches a visitor, but the code that shows it is no longer needed. `modules/Users/resources/pages/AuthSetupGuide.vue` lists every piece.

The [deployment checklist](https://voltis.io/docs/deployment/config-and-env-in-production#deployment-checklist) in the documentation lists every other setting a production server needs.
