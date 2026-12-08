# Migrations

**Full migrations are not in the MVP.** They are planned for after it, and will replace what this page describes. What the MVP ships is basic support, and the way we advise you to create and change your app's own tables until then: plain PostgreSQL files in `database/migrations/`, which `bun voltis db:migrate` runs once on each database, keeping a record of each one it ran.

It is kept small on purpose. It does not work out what has changed in your `table()` declarations, write a migration for you, or undo one: you write each change as SQL, and keep the declaration in step with it by hand.

---

## Your tables, not the framework's

Migrations are for your app's own tables. The framework's tables come from their install commands, which you run before your migrations, since your tables may refer to `users`:

| Command | Creates |
| --- | --- |
| `bun voltis users:install` | The users table, with the starter kit's own columns, and auth's tables of links and codes (it runs `auth:install-tables` first) |
| `bun voltis session:install-table` | The table sessions are kept in |
| `bun voltis queue:install-tables` | The queue's tables, for a `database` queue connection |
| `bun voltis mail:install-table` | The mail history's table, when the history is on |

The install commands are a starting point. A change after them, such as a column you add to the users table, is a migration like any other ([The users table — Adding a column of your own](../auth/the-users-table.md#adding-a-column-of-your-own)).

---

## Writing a migration

A migration is a file directly inside `database/migrations/`, at your app's root. Its name is a number, an underscore and a short description, ending in `.sql`:

```tree
database/
  migrations/
    0001_create_posts.sql
    0002_add_posts_published_at.sql
    README.md                   ← left alone: only .sql files are migrations
```

- **One migration per change:** create a table, add or change a column, add an index, drop a table.
- **Migrations run in the order of their numbers.** Pad the number with zeros, so the folder lists them in that order too. Two migrations with the same number, from two branches, run in the order of their names, and both run.
- **A number is taken when its migration merges.** Renumber a migration on its branch before it merges if another took the number, but never once it has run anywhere.
- **Never edit a migration once it has run anywhere.** The record says it ran, so the edit would never run there. Write a new migration instead.
- **Write no `BEGIN`, `COMMIT` or `ROLLBACK`.** `db:migrate` runs each migration in a transaction of its own, and any of these would end it.
- **Write timestamps as `timestamptz(3)`,** the precision the framework's date and time values carry, **and give a foreign-key column its key's exact type:** `bigint` for a key from `idPrimaryKey()`, `uuid` for one from `uuidPrimaryKey()`.

```sql
-- database/migrations/0001_create_posts.sql
create table posts (
    id bigint generated always as identity primary key,
    author_id bigint not null references users (id),
    title text not null,
    created_at timestamptz(3) not null default now(),
    updated_at timestamptz(3) not null default now()
);

create index posts_author_id_index on posts (author_id);
```

Change the table's `table()` declaration in the same commit as its migration, so the two stay in step:

```typescript
// modules/Blog/Infrastructure/Persistence/Schema/PostsTable.ts
import { foreignId, idPrimaryKey, table, text, timestamps } from 'voltis/database';

import { users } from '@modules/Users/Infrastructure/Persistence/Schema/UsersTable';

export const posts = table('posts', {
    id: idPrimaryKey(),
    authorId: foreignId(() => users.id),
    title: text(),
    ...timestamps(),
}, { timestamps: true });
```

Nothing compares the two: [`schema:validate`](./schema/validating-schemas.md) checks the declarations against each other, never against the database. [Declaring tables — the database must match the declaration](./schema/declaring-tables.md#the-database-must-match-the-declaration) is the checklist.

---

## Running them

```bash
bun voltis db:migrate --dry-run                # list the migrations that would run, in order, and run none
bun voltis db:migrate                          # run every migration that has not run on the database
bun voltis db:migrate --connection=analytics   # on a named connection, rather than the default
```

```
Ran 0001_create_posts.sql
Ran 0002_add_posts_published_at.sql
✔ Ran 2 migrations.
```

Run it in development after writing a migration, or pulling one a colleague wrote. It can run again safely: a migration that has run is skipped. What it does, in order:

- **It reads the folder.** A `.sql` file named any other way stops it before anything runs, naming the file. With no `database/migrations/` folder, it has nothing to run.
- **It reads every migration that has not run** before it runs the first, so one it cannot read (empty, not UTF-8 text, or a symbolic link, which is never read) stops it with nothing run.
- **It runs each migration in a transaction of its own,** with the row that records it, so the migration's changes and its record stand together or neither does.
- **A migration that fails is rolled back, and stops the command.** The migrations before it stand, and the ones after it have not run. Fix it, and run the command again.
- **Two runs at once on one database run each migration once.** Each migration's transaction first locks the record table, so the second run waits, then finds the migration recorded.

---

## Deploying a release with migrations

A release that adds a migration changes the production database, and a migration is never undone for you. On each deploy, before the new release starts:

1. **Back up the database.** A migration that ran cannot be rolled back by `db:migrate`, so the backup is the way back when data is damaged ([Undoing a migration](#undoing-a-migration)). Take a snapshot through your database host, or a dump with `pg_dump`, which `pg_restore` restores:

   ```bash
   pg_dump -Fc your_database > before-release.dump
   ```

2. **See what will run** with a dry run, and check it is what the release should change:

   ```bash
   bun voltis db:migrate --dry-run
   ```

3. **Run them:**

   ```bash
   bun voltis db:migrate
   ```

4. **Then start or restart the new release,** since its code expects the new tables.

A built app runs the command through its bundle, `bun dist/main.compiled.js db:migrate`, so ship `database/migrations/` beside `dist/` ([Running your app — Ship](../getting-started/running-your-app.md#ship)). A deploy from a Git checkout runs it after the build and before the restart ([Running your app — From a Git checkout on the server](../getting-started/running-your-app.md#from-a-git-checkout-on-the-server)).

Write each change so the release still running survives it until the new one starts: add a column before the code uses it, and drop one only once no running code reads it.

### An index built concurrently

`create index concurrently` cannot run inside a transaction, so `db:migrate` cannot run it. Run it yourself with `psql`, then record its migration by hand, before `db:migrate` next runs:

```sql
create index concurrently posts_title_index on posts (title);
insert into app_migrations_scripts (name) values ('0003_add_posts_title_index.sql');
```

---

## Undoing a migration

There is no rollback command and no "down" migration: undoing a change is left to full migrations. Until then, undo a migration in the way that fits what went wrong:

- **A migration that failed needs nothing.** It ran in a transaction, which rolled back, and it is not recorded. Fix it, and run `db:migrate` again.
- **A migration that ran but was wrong is undone by a new migration.** Write the reverse of its change in the next migration, such as `0006_drop_posts_published_at.sql`, and deploy it like any other. It undoes the change in the same way on every database, and the record shows both.
- **A release that goes wrong in production: put the previous release back first.** Most changes need no undoing in the database, since the previous release ignores a table or column it does not know, which is why each change is written so the running code survives it. Write the reversing migration once you know what went wrong.
- **A migration that damaged data: restore the backup** taken before the deploy, then deploy the previous release. Everything written since the backup is lost, so this is the last resort.

### While a migration has run only on your own database

Until a migration is merged, while it has run on your development database and nowhere else, you may change it rather than write another: undo its change by hand, delete its row from the record table, fix the file, and run `db:migrate` again.

```sql
alter table posts drop column published_at;
delete from app_migrations_scripts where name = '0005_add_posts_published_at.sql';
```

Never do this once the migration has run anywhere else, such as a colleague's database, staging or production. Those databases keep the version that ran, their record says it ran, and the edited file never runs there, so the databases drift apart with nothing to tell you.

---

## The record table

`app_migrations_scripts` records each migration that has run on a database, by its file name, with the time it ran:

```sql
create table if not exists app_migrations_scripts (
    name text primary key,
    ran_at timestamptz(3) not null default now()
);
```

`db:migrate` creates it on its first run, in the first schema of the connection's search path. Each database keeps its own, so yours, a colleague's, staging and production each know which migrations they have run. To see them:

```sql
select name, ran_at from app_migrations_scripts order by name;
```

It is the command's own table, so it has no `table()` declaration in your app.

---

## When full migrations land

Full migrations will replace `db:migrate` and its record table. A database built from these migrations is planned to become the starting point full migrations take over from, so the tables it already has are not created again. Until then, the files in `database/migrations/` are the history of how your tables came to be.

---

## Related

- [Declaring tables](./schema/declaring-tables.md) — `table()`, and keeping the database in step with a declaration.
- [Schema](./schema/index.md) — the schema cluster: column types, keys and relations, constraints and indexes, and the plans for full migrations.
- [Validating schemas](./schema/validating-schemas.md) — what `schema:validate` checks, and what it does not.
- [Running your app](../getting-started/running-your-app.md) — what a deploy ships beside the bundle, and a deploy from a Git checkout.
- [Config and env in production](../deployment/config-and-env-in-production.md) — the deployment checklist.
- [Setting up auth](../auth/setting-up.md) — `users:install` and auth's tables.
