# Migrations

Full migrations are not in the MVP: they are planned for after it, and will replace what is here. Until they land, this folder is a basic stand-in: it holds the changes to your app's own tables as plain PostgreSQL files, and `bun voltis db:migrate` runs them.

- **One migration per change:** create a table, add or change a column, add an index.
- **Name each one with a number, an underscore and a description,** such as `0001_create_posts.sql`. The migrations run in the order of their numbers.
- **Never edit a migration once it has run anywhere.** Write a new one.
- **Run them with `bun voltis db:migrate`,** in development and on each deploy. It runs every migration that has not run on the database yet, each in a transaction of its own, and records it in the `app_migrations_scripts` table. `--dry-run` lists them without running them.
- **On a deploy, back up the database first,** then run `--dry-run` to see what will run, then `db:migrate`, then start the new release.
- **There is no rollback.** A migration that ran is undone by a new migration that reverses it; when data is damaged, the backup is the way back.
- **Write no `BEGIN`, `COMMIT` or `ROLLBACK` in a migration.** The command runs each one in a transaction already.
- **Change the table's `table()` declaration in the same commit** as the migration that changes the table.

The framework's own tables are not created here: their install commands create them, such as `bun voltis queue:install-tables` and `bun voltis session:install-table`.

<!-- TODO: link the documentation site's page on migrations once the site is live. -->
The page *Migrations*, in the database section of the Voltis documentation, covers this in full.
