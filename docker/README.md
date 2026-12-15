# Voltis development environment

A single container you shell into and treat like a server, with PostgreSQL running inside it.

This is deliberately **not** the usual "app container plus database container" arrangement. For local development one box you can `bash` into is simpler to reason about and to operate, and the database being disposable is a feature rather than a compromise. Nothing here is intended to resemble a production deployment.

---

## Prerequisites

- Docker Desktop (or any Docker with Compose v2).
- Roughly 2 GB of disk for the image.

Nothing else. Bun, Node, PostgreSQL and the toolchain all live inside the container — you do not install them on your machine.

---

## Quick start

```bash
cp .env.example.docker .env.docker
```

```bash
docker compose --env-file .env.docker up -d --build
```

```bash
docker exec -it Voltis-Dev bash
```

The first build takes a few minutes. You will land in `/projects/Voltis-Framework`, where your working tree is mounted. From there:

```bash
bun install && bun run typecheck && bun run test:all
```

---

## ⚠️ The `--env-file` flag is not optional

Compose auto-loads a file named exactly `.env` and nothing else. Ours is `.env.docker`, so **every** Compose command must name it:

```bash
docker compose --env-file .env.docker <command>
```

Omitting it does not error. Compose falls back to the defaults baked into `docker-compose.yml`, your overrides are silently ignored, and the command still appears to work — which is exactly what makes the mistake hard to spot.

An alias removes the repetition:

```bash
alias voltis-compose='docker compose --env-file .env.docker'
```

---

## What is inside

| | |
|---|---|
| Base | Ubuntu 26.04 LTS |
| Runtime | Bun (pinned to the repository's `.bun-version`) |
| Node.js | 24 LTS, via NodeSource — present for npm-ecosystem tooling only; Voltis itself runs on Bun |
| Database | PostgreSQL 18, from the PGDG apt repository |
| Tooling | build-essential, git + git-lfs, nano, less, jq, tree, htop, rsync, and the usual network diagnostics |

Toolchain versions are build arguments — change them in `.env.docker` and rebuild.

---

## Daily use

```bash
docker compose --env-file .env.docker stop
```

```bash
docker compose --env-file .env.docker start
```

The start/stop buttons in Docker Desktop do exactly the same thing and are safe to use. **Do not use the trash icon** — that removes the container, which destroys the database (see below).

Because start/stop only resumes an existing container, they never re-read `.env.docker`. If you change a value there, you need `up -d` (or `up -d --build` for version and database arguments) to apply it.

---

## Data lifecycle — read this once

The PostgreSQL data directory lives in the container's writable layer. There is **no volume** behind it, deliberately: this database is disposable.

| Command | Database |
|---|---|
| `stop` / `start` / `restart` | preserved |
| `down` | **destroyed** |
| `up --build` | **destroyed** |

Both destructive cases rebuild a clean, fully-provisioned database from the image, so nothing breaks — you simply lose the contents. Anything you need to keep belongs in a migration or a seed script, not in the container.

If you want the data to survive, `docker-compose.yml` has a commented two-block change that adds a named volume. Because it is a *named* volume, Docker seeds it from the image on first use, so the pre-built role, databases and extensions come with it.

---

## Connecting to PostgreSQL

One cluster, two routes in. Credentials are development-only and live in `.env.docker`.

**From inside the container** (this is what Voltis will use):

```
postgres://voltis:voltis@127.0.0.1:5432/voltis_dev
```

**From a GUI client on your machine** — DataGrip, TablePlus, pgAdmin — via the published port:

| Field | Value |
|---|---|
| Host | `localhost` |
| Port | `5432` |
| Database | `voltis_dev` (also `voltis_test`) |
| User / Password | `voltis` / `voltis` |
| SSL | off |

Two databases are created: `voltis_dev` for general work and `voltis_test` for the suite.

### What is already configured

- **UTF-8 is asserted, not assumed.** The cluster is created explicitly with `--locale=C.UTF-8 --encoding=UTF8`, and the build fails if the result is not UTF8. An unset locale silently produces a `SQL_ASCII` cluster, which would break the framework's UTF-8-end-to-end invariant.
- **`C.UTF-8` collation** is bytewise and therefore stable across glibc upgrades, unlike locale-based collations which can silently invalidate text indexes.
- **UTC** everywhere in the database; presentation timezone is the application's concern.
- **`fsync` and `synchronous_commit` are off.** A large speed win for the test suite, traded against crash-safety — acceptable precisely because this database is disposable. Never point real data at this configuration.
- **18 extensions** are pre-created in both databases, including `pgcrypto`, `citext`, `pg_trgm`, `ltree`, `hstore`, `tablefunc`, `postgres_fdw`, `dblink`, `pgvector`, and the diagnostic set (`pg_stat_statements`, `amcheck`, `pgstattuple`, `pageinspect`). Every contrib extension is available even if not enabled — `SELECT * FROM pg_available_extensions;` lists them, and `CREATE EXTENSION <name>;` turns one on.

Server configuration lives in `/etc/postgresql/18/main/conf.d/10-voltis-dev.conf` inside the container and is editable at runtime. Most settings need `pg_ctlcluster 18 main reload`; `shared_preload_libraries` and `max_connections` need `restart`.

---

## `pglog` — query visibility

A helper installed in the container for turning query logging on and off while you work.

```
pglog status         what is being logged right now
pglog plans on|off   auto_explain — the plan the server actually used
pglog sql on|off     log_statement — the SQL text as the server received it
pglog on             both on
pglog off            both back to resting
pglog tail           follow the log file
```

Both are **off by default** and each is one command away. The typical loop when working on the query builder is `pglog sql on` (cheap, leave it on) plus `pglog plans on` only while investigating something specific.

Turning plans on is genuinely expensive: `auto_explain.log_analyze` instruments **every** statement executed, not only the ones that get logged, so the whole database slows down while it is on. `pglog` says so when you enable it.

---

## Ports

| Host | Container | |
|---|---|---|
| 8080 | 80 | HTTP |
| 8443 | 443 | HTTPS |
| 5173 | 5173 | dev server |
| 5174 | 5174 | dev server / HMR |
| 5432 | 5432 | PostgreSQL |

Every port is published on all of your machine's network interfaces, so another device on your network, such as a phone, can open the dev server. Postgres is reachable the same way, and its superuser has the local default password `voltis`: on a network you do not trust, set `PUBLISH_ADDRESS=127.0.0.1` in `.env.docker` to keep every port to your machine. Change the host side in `.env.docker` if something on your machine already holds a port, then `up -d` to apply.

---

## Making changes to the environment

Edit the `Dockerfile` and rebuild:

```bash
docker compose --env-file .env.docker up -d --build
```

**Do not `docker commit` a snapshot image.** The Dockerfile is the source of truth; a snapshot immediately starts drifting from it, and recovering from that drift is the problem this setup exists to prevent. If you install something worth keeping, add it to the Dockerfile.

Your git identity is deliberately not baked into the image — it is personal, and does not belong in an image other people build. VS Code injects it automatically when you attach; otherwise set it once inside the container with `git config --global`.

---

## If you are coming from MySQL

The differences most likely to trip you up:

- **Tables live one level deeper**: `database → schema → table`. A MySQL "database" is really a PostgreSQL *schema*; the default is `public`. A PostgreSQL *database* is a higher level with no MySQL equivalent, and you cannot join across two of them.
- **Comparisons are case-sensitive** by default. Use `ILIKE`, `lower()`, or the `citext` type.
- **Unquoted identifiers fold to lowercase**, not to whatever you typed.
- **A connection is an OS process, not a thread** — far more expensive than MySQL's. Keep pool sizes modest.
- **DDL is transactional.** `BEGIN; ALTER TABLE …; ROLLBACK;` genuinely rolls back, which is why migrations should always run inside one transaction.

---

## Files

```
docker-compose.yml        ports, mount, runtime configuration
.env.example.docker       committed template
.env.docker               your local copy (gitignored)
docker/
  Dockerfile              the image
  entrypoint.sh           starts PostgreSQL, clean shutdown on `docker stop`
  pglog.sh                installed in the container as `pglog`
```

---

## Related

- [CONTRIBUTING.md](../CONTRIBUTING.md) — repository structure, conventions, and code style.
- [Framework documentation](../packages/voltis-framework/docs/README.md) — user-facing docs for Voltis itself.
