-- The users table's is_admin column, declared in
-- modules/Users/Infrastructure/Persistence/Schema/UsersTable.ts. The
-- table itself comes from users:install, which runs first.
-- "if not exists", so a database that already has the column takes this
-- migration as run.
alter table users add column if not exists is_admin boolean not null default false;
