# The users table

Your users live in a table of your own app's, declared like any other table, with the columns auth needs spread in by `userColumns()`. Auth reads and writes those columns; every other column is yours.

---

## Declaring it

```typescript
// modules/Users/Infrastructure/Persistence/Schema/UsersTable.ts
import { userColumns } from 'voltis/auth';
import { softDeletes, table, text, timestamps } from 'voltis/database';

export const users = table('users', {
    ...userColumns(),
    firstName: text(),
    lastName: text(),
    ...timestamps(),
    ...softDeletes(),
}, { timestamps: true, softDeletes: true });

declare module 'voltis/auth'
{
    interface AuthTypes
    {
        users: typeof users;
    }
}
```

The module that owns your users names the table once, with `Auth.configure({ users })` in its `boot()` ([Setting up](./setting-up.md#authconfigure)).

### What `userColumns()` declares

| Column | Its SQL | What it holds |
|---|---|---|
| `id` | `bigint`, generated as an identity | The user's key |
| `email` | `citext`, unique | The address, compared without regard to letter case |
| `passwordHash` | `text`, `null` when the user has no password | The password's hash. It never leaves the framework |
| `emailVerifiedAt` | `timestamptz(3)`, `null` until verified | When the address was verified |
| `sessionsInvalidatedStamp` | `text`, filled by the database | What a session is checked against, below |

`userColumns({ id: 'uuid' })` declares a `uuid` key instead, made by the database. The key's kind must match `session.userIdType` in `config/session.ts`, `'bigint'` by default, since the session keeps the signed-in user's id.

### The `declare module` block

The block tells TypeScript which table is your users table, so every user auth hands back is typed as a row of it: `context.user.firstName` is a `string`. A table that lacks one of auth's columns fails to compile there, with an error that names `UsersTableLacksAuthColumns`.

### What `Auth.configure()` checks

TypeScript catches most mistakes where the table is written. `Auth.configure()` checks the rest as the app boots, and throws `AuthUsersTableError`, naming the column, when:

- what it was given is not a `table()` declaration;
- one of auth's columns is missing, or not of the type or nullability above;
- the primary key is not `id` alone;
- the key's kind does not match `session.userIdType`;
- `email` is not unique on its own;
- the stamp column has no default.

---

## The user auth hands out

`context.user`, and every user an `Auth` call answers, is an `AuthUser`: a frozen, read-only copy of the user's row, without `passwordHash` and without `sessionsInvalidatedStamp`. It is not a row the ORM tracks, so changing it changes nothing.

To change a user, load them through a repository of your own by their id:

```typescript
// modules/Users/Infrastructure/Persistence/UserRepository.ts
import { TableRepository } from '@shared/Infrastructure/Persistence/TableRepository';
import { users } from '@modules/Users/Infrastructure/Persistence/Schema/UsersTable';

export class UserRepository extends TableRepository<typeof users>
{
    protected readonly table = users;
}
```

```typescript
// modules/Users/Interface/Requests/UpdateProfileRequest.ts
import { RequestValidation, v } from 'voltis/validation';

export class UpdateProfileRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            firstName: v.string().required().min(1).max(80),
            lastName:  v.string().required().min(1).max(80),
        });
    }
}
```

```typescript
// modules/Users/Interface/Controllers/ProfileController.ts
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';

import { UserRepository } from '@modules/Users/Infrastructure/Persistence/UserRepository';
import { UpdateProfileRequest } from '@modules/Users/Interface/Requests/UpdateProfileRequest';

export class ProfileControllerDefinition extends Controller
{
    public constructor(private readonly users: UserRepository)
    {
        super();
    }

    public async update(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(UpdateProfileRequest);
        const user = await this.users.findOrFail(context.auth.userOrFail().id);

        user.firstName = input.firstName;
        user.lastName = input.lastName;

        this.users.stage(user);
        await this.commit();

        return context.response.noContent();
    }
}

export const ProfileController = bindController(ProfileControllerDefinition);
```

Change auth's own columns through auth's calls, never by writing them: the address with [Changing an email address](./changing-an-email-address.md), the password with [Passwords](./passwords.md). An app that writes `email` itself must also clear `emailVerifiedAt`, or a magic link would sign in to an address nobody proved.

`context.user` is read as the request arrives, so it still shows the old first name for the rest of a request that changed it.

---

## Adding a column of your own

A column of your own is declared beside auth's, as `firstName` and `lastName` are above. The install commands are the table's starting point: `auth:install-tables` creates it with auth's columns, and the starter kit's `users:install` adds the kit's own. A column you add after that is added by a migration, in the same commit as its declaration ([Migrations](../database/migrations.md)):

```sql
-- database/migrations/0004_add_users_phone.sql
alter table users add column phone text;
```

`bun voltis db:migrate` runs it, in development and on each deploy. Without the starter kit, `bun voltis auth:install-tables` lists each declared column the table lacks, with the `ALTER TABLE` statement to put in a migration.

A table that already holds users refuses a `not null` column with no default, since their rows would have nothing in it. Give the column a default, or let it be `null`.

A column such as `isAdmin` is a real column of your table, so auth cannot keep it out of what a form sends: pass `Auth.createUser()` the fields of a validated request, which holds only what the request class declares ([Creating and deleting users](./creating-and-deleting-users.md#creating-a-user)).

---

## Retired users

With the `softDeletes` option, as above, `Auth.deleteUser()` retires a user by default, setting `deletedAt` rather than deleting the row ([Creating and deleting users](./creating-and-deleting-users.md#deleting-a-user)). A retired user:

- cannot sign in, and no `Auth` finder finds them;
- has their sessions signed out, and any session of theirs that a failed revocation missed is a guest's at its next request;
- keeps their address taken: a new account cannot be made with it, so nobody can sign up as them.

---

## The sessions-invalidated stamp

`sessionsInvalidatedStamp` is the text of a UUID the database fills. A session keeps the stamp the user had when they signed in, and every request compares it with the user's: when they differ, the session is signed out. A password reset, a password change or a change of address that signs the user's other sessions out replaces the stamp in the same statement as the change. That is what signs those sessions out, in every server process, even when deleting their rows failed.

An app that writes the column itself, to sign a user out everywhere, must write a new UUID's text, never an empty or a repeated value.

---

## Related

- [Setting up](./setting-up.md) — naming the table with `Auth.configure()`.
- [Creating and deleting users](./creating-and-deleting-users.md) — `Auth.createUser()`, `Auth.deleteUser()` and the finders.
- [Table repositories](../database/orm/table-repositories.md) — loading and changing rows of your own tables.
- [Declaring tables](../database/schema/declaring-tables.md) — `table()` and its columns.
- [Soft deletes](../database/orm/soft-deletes.md) — retired rows, and what reads them.
