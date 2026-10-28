# Timestamps

On a table declared with the `timestamps` option, a repository's commit records when each row was created and last changed: its INSERT stamps the creation and update times, and an UPDATE that changes something stamps the update time. Every time one commit stamps is the same instant, one reading of the framework clock, `Clock.now()`, taken as the commit is planned.

Nothing at a call site has to remember to set the times, and a frozen clock fixes them in a test. Query-builder writes honour the same option, with rules of their own: one clock reading per statement, an UPDATE that only moves counters stamped only under `withTimestamps()`, and an INSERT from a SELECT left to the columns' defaults. The builder's side, with its opt-outs, is on [Writing — Timestamps and versions](../query-builder/writing.md#timestamps-and-versions). This page covers what a commit stamps, and how that compares with the other writes.

---

## Declaring the option

The Blog's `posts` table spreads `timestamps()` into its columns and turns the option on:

```typescript
// modules/Blog/Infrastructure/Persistence/Schema/PostsTable.ts
import { foreignId, idPrimaryKey, integer, softDeletes, table, text, timestamps } from 'voltis/database';
import { users } from '@modules/Accounts/Infrastructure/Persistence/Schema/UsersTable';

export const posts = table('posts', {
    id: idPrimaryKey(),
    authorId: foreignId(() => users.id),
    title: text(),
    slug: text().unique(),
    body: text(),
    version: integer().default(1),
    ...timestamps(),
    ...softDeletes(),
}, { timestamps: true, softDeletes: true, versionColumn: true });
```

- **`timestamps: true`** names the `createdAt` and `updatedAt` columns `timestamps()` declares: two `timestamptz(3)` columns defaulted to `now()`, so both are optional in an INSERT and arrive as `Instant`.
- **An object names columns declared another way**: `{ timestamps: { createdAt: 'publishedAt', updatedAt: 'editedAt' } }`. Each must be a `timestamptz` the database does not generate. The checks `table()` runs on the option, with their messages, are on [Declaring tables — Declaration checks](../schema/declaring-tables.md#declaration-checks).
- **The option is what stamps, not the columns.** `timestamps()` only declares the two columns. The Blog's `comments` table declares a `createdAt` of its own, `timestamptz(3).default(now())`, with no option, so no write stamps it and each comment takes the database's default when its INSERT leaves the column out.

`bun voltis create:table` writes `...timestamps()` and `{ timestamps: true }` into the table it generates. It has no flags for the `softDeletes` or `versionColumn` options: add those by hand ([Generators](../../console/generators.md)).

The table's other options, `softDeletes` and `versionColumn`, have pages of their own: [Soft deletes](./soft-deletes.md) and [Optimistic locking](./optimistic-locking.md).

---

## What a commit stamps

A new post written by `this.commit()` in a controller action, then the SQL its commit sends, and the SQL of a later commit that saves an edited title:

```typescript
// Illustrative — PostController's store action
const post = this.posts.make({ authorId: input.authorId, title: input.title, slug: input.slug, body: input.body });

this.posts.stage(post);
await this.commit();

this.posts.persisted(post).createdAt;   // → Instant — the time the commit stamped
```

```sql
insert into "posts" ("author_id", "title", "slug", "body", "created_at", "updated_at") values ($1, $2, $3, $4, $5, $6) returning …
update "posts" set "title" = $1, "updated_at" = $2, "version" = "posts"."version" + $3 where "posts"."id" = $4 and "posts"."version" = $5
```

- **An INSERT stamps both times.** The creation and update times of a new row are the commit's time, unless the row sets one itself ([below](#a-time-the-object-sets-itself-is-kept)).
- **An UPDATE that changes something stamps the update time**, and leaves the creation time as it is. Only the columns that changed are written, beside what the table's options manage ([The unit of work — What a commit writes](./unit-of-work.md#what-a-commit-writes)).
- **A save that changes nothing writes nothing**, so it stamps nothing. Staging an object whose columns all hold what they were loaded with sends no SQL.
- **A retirement and a restore stamp the update time.** On a table with the `softDeletes` option, a `remove()` sets the soft-delete column and the update time to the same instant, and a `restore()` stamps the update time as it clears the column ([Soft deletes](./soft-deletes.md)).
- **A DELETE stamps nothing.** `hardDelete()`, and `remove()` on a table without the `softDeletes` option, delete the row.
- **A row takes the times it was stamped with.** After its commit, a table repository's row holds the stamped `createdAt` and `updatedAt`, so `persisted(post).createdAt` above is the commit's time. An aggregate's entity takes none of them ([Aggregates and their parts](#aggregates-and-their-parts)).

### A time the object sets itself is kept

A commit stamps only the times the object leaves to it:

- **On an INSERT**, a time the new row holds is written as it is, and only the other is stamped. A post imported from another system keeps the time it was first published:

  ```typescript
  // Illustrative — inside a PostController action, with Instant from voltis/datetime
  const post = this.posts.make({
      authorId: input.authorId,
      title: input.title,
      slug: input.slug,
      body: input.body,
      createdAt: Instant.fromIso(input.publishedAt),   // kept: the commit stamps updatedAt only
  });
  ```

- **On an UPDATE**, an update time the object changed itself is written instead of the commit's. One it left as it was — the value it was loaded with, or its last commit wrote, even when assigned again — counts as unchanged, and is stamped.

There is no repository call that turns stamping off, and none that stamps a row with no other change. On a table with the option, every UPDATE a commit sends writes the update time: the commit's, or, on a save, one the object changed. Setting the time yourself records a change the row's other columns do not hold: `post.updatedAt = Clock.now()`, then staging the post, sends an UPDATE whose only change is the update time; on a versioned table such as `posts`, the version moves on and is checked, as on any save. An UPDATE that must leave the update time as it was goes through the query builder's `withoutTimestamps()` ([Writing — Timestamps and versions](../query-builder/writing.md#timestamps-and-versions)).

### One time per commit

The commit reads the framework clock once, when it is planned, and every time it stamps is that one instant: every INSERT and UPDATE it sends, and a retirement's soft-delete column, across every table it writes. Posts staged together share their creation time to the millisecond:

```typescript
// Illustrative — inside a PostController action
const first = this.posts.make({ authorId: 7, title: 'One', slug: 'one', body: '…' });
const second = this.posts.make({ authorId: 7, title: 'Two', slug: 'two', body: '…' });

this.posts.stage(first);
this.posts.stage(second);
await this.commit();   // both rows: the same created_at and updated_at
```

Each commit takes its own reading, so a request that commits twice stamps two times. The time comes from the application's clock, not the database's: the column's `now()` default fills a time only for an INSERT that leaves the column out, such as a raw INSERT, and a raw UPDATE leaves the update time as it was.

---

## Aggregates and their parts

On an aggregate repository the root's table and each part's table follow their own options. The Orders module's `orders` table has the `timestamps` option, and `order_lines` has none:

- **A new root is stamped on its INSERT.** `OrderRepository.toRow()` returns `id`, `customerId` and `status`, leaving both times to the commit. A new root whose mapping returns a time column sets it itself, and the INSERT keeps what it returns. On a later UPDATE, a returned time is kept only when it differs from the one the root was loaded with, or last committed with; one that has not changed is stamped over, and the entity keeps the time it holds.
- **A part's writes take its own table's options.** A part table with the `timestamps` option has its parts' INSERTs and UPDATEs stamped like any row's ([Aggregate repositories](./aggregate-repositories.md)).
- **A change to the parts alone stamps the root.** Adding a line to a placed order writes the line, and an UPDATE of the order that sets only its update time, since the aggregate changed. A root whose table has neither the `timestamps` nor the `versionColumn` option has nothing of its own to write, and only the parts are written.

  ```sql
  insert into "order_lines" ("id", "sku", "quantity", "unit_price", "order_id") values ($1, $2, $3, $4, $5) returning …
  update "orders" set "updated_at" = $1 where "orders"."id" = $2
  ```

- **An entity takes none of the stamped values.** An entity is the source of its own values, so after its commit an `Order` does not hold the times its row was stamped with. Read an aggregate's times through a read model, as `OrderSummaryReadModel` reads `orders.createdAt` into its DTO's `placedAt`, or have the entity record a time it needs at once and return it from `toRow()`: the INSERT keeps it, and so does an UPDATE when the entity has changed it.

---

## Commits, upserts and builder writes

The writes that honour the `timestamps` option each read the clock at their own moment:

| Write | The time it stamps | Skipping the stamp |
|---|---|---|
| A repository's `commit()` | One reading per commit, shared by every write it sends | None. A time a new row holds is kept on its INSERT, and an update time the object changes is written instead of the stamp on an UPDATE |
| `firstOrCreate()`, `updateOrCreate()` | One reading per call. An INSERT is stamped with both times, an UPDATE with its update time, and a row the call leaves alone keeps both ([Upserts — Times and versions](./upserts.md#times-and-versions)) | No call: a time the call's values set is kept |
| A query-builder `insert()`, `update()` or `merge()` | One reading each time the statement compiles | `withoutTimestamps()`, on the statement ([Writing — Timestamps and versions](../query-builder/writing.md#timestamps-and-versions)) |
| Raw SQL and tagged templates | Never stamped | Not applicable: they run as written |

The upserts and the builder write at once, outside the commit, so the writes of one request can carry several times: a commit's, and each upsert's or builder statement's.

---

## Frozen clocks in tests

Every stamp is read through the static `Clock` facade, so `Clock.freeze()` fixes the time every later commit, upsert and builder write stamps, and `Clock.travel()` moves it on between two of them:

```typescript
// Illustrative — in a test, before the code under test commits
import { Clock, Duration, Instant } from 'voltis/datetime';

Clock.freeze(Instant.fromIso('2024-01-15T10:00:00Z'));
// a commit from here stamps 2024-01-15T10:00:00.000Z

Clock.travel(Duration.ofMinutes(5));
// the next commit stamps 2024-01-15T10:05:00.000Z
```

`Clock.restore()` puts the system clock back. The clock's test idioms are on [Clock and testing](../../datetime/clock-and-testing.md).

---

## What to watch

- **The times are the application's clock.** A commit stamps what `Clock.now()` reads on the server that runs it, not what the database's clock reads. Servers whose clocks disagree write times that disagree. A row a raw INSERT writes takes the column's `now()` default from the database's clock, and a raw UPDATE leaves the update time as it was.
- **Rows one commit writes share their times.** Ordering by `createdAt` alone leaves rows staged together in no defined order among themselves. Order by the key as well where the order matters; a keyset `paginate()` adds the primary key as its tie-breaker.
- **An entity never sees its stamped times.** They reach a table repository's row after its commit, never an aggregate's entity. Read them through a read model, or record them on the entity yourself.
- **A time set on the object is written as set.** A `createdAt` or an `updatedAt` a new row holds, or one changed on a loaded row, is written as it is: the commit stamps only the times the object leaves to it. Leave the columns alone to have them stamped.
- **A save with no change leaves the update time alone.** Assign `updatedAt` yourself when a change should be recorded that the row's columns do not hold.

---

## Related

- [Writing — Timestamps and versions](../query-builder/writing.md#timestamps-and-versions) — the builder's stamping rules, `withTimestamps()`, `withoutTimestamps()` and `withoutVersioning()`.
- [Optimistic locking](./optimistic-locking.md) — the `versionColumn` option, which every UPDATE a commit stamps also moves on.
- [Soft deletes](./soft-deletes.md) — the retirement and the restore, and the time a retired row keeps.
- [The unit of work](./unit-of-work.md) — what a commit writes, its transaction shapes, and the row values it takes once the writes stand.
- [Aggregate repositories](./aggregate-repositories.md) — `toRow()`, owned parts, and what an entity takes after its commit.
- [Clock and testing](../../datetime/clock-and-testing.md) — `Clock.freeze()`, `Clock.travel()` and the other test idioms.
- [Declaring tables — Declaration checks](../schema/declaring-tables.md#declaration-checks) — the `timestamps` option and the checks it runs at declaration.
