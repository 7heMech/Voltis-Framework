# The unit of work

The unit of work is the ORM's engine: one record per request scope of the objects your code has loaded, the writes it has staged and the callbacks waiting for those writes to stand. Repositories hand objects out and record what to do with them — `this.posts.stage(post)` — and one call writes it all: `await this.commit()`. Nothing reaches the database in between, so a use case can read, apply its rules and change several objects, then write the result as one planned unit, with every refusal the plan can make raised before any SQL is sent.

Both tiers stand on it: a [table repository](./table-repositories.md) stages rows, an [aggregate repository](./aggregate-repositories.md) stages roots with their parts, and one commit writes both. It is not a container service and has no class to inject: application code reaches it through the commit methods — `commit()`, `transactional()`, `discard()`, `afterCommit()` and `clear()` — protected on `Service`, `Handler`, `Controller`, `Middleware`, `Command`, `Listener`, `Subscriber` and `Job` ([The application layer](../../core-concepts/application-layer.md)). It writes through the [query builder](../query-builder/index.md); its reads join [transactions](../transactions.md) like any other `db()` work, and a `commit()` inside a read-write transaction writes into it as a flush.

```typescript
// Illustrative — PostController's update action, from Table repositories
public async update(context: Context): Promise<HttpResponse>
{
    const id = await context.request.paramAs('id', v.number().integer().positive());
    const input = await context.request.validate(UpdatePostRequest);
    const post = await this.posts.findOrFail(id);   // tracked by this request's unit of work

    post.title = input.title;
    post.body = input.body;

    this.posts.stage(post);   // recorded, no SQL
    await this.commit();      // planned, written, applied

    return context.response.json({ data: { id: post.id } });
}
```

```sql
update "posts" set "title" = $1, "body" = $2, "updated_at" = $3, "version" = "posts"."version" + $4 where "posts"."id" = $5 and "posts"."version" = $6
```

Staging is synchronous and does no IO. `commit()` takes what is staged, plans every statement in memory, sends them in the transaction shape the situation calls for, and only once the writes stand applies the results to the objects it wrote — keys, stamps and versions.

---

## One unit of work per request scope

Each request scope — the frame a kernel opens around one HTTP request or one console command run — has a unit of work of its own, created the first time the scope uses it:

- **An HTTP request** has one, and so does **a console command run**.
- **A command called in-process** (`app().callCommand(...)`) runs in a scope of its own inside its caller's request, with a unit of work of its own. The two read each other's objects, since both belong to one request, but each holds its own object for a row both read, and each commits only what it staged: an object the other has loaded or stored is refused ([`CrossRequestEntityError`](../errors.md#crossrequestentityerror)). A new object either one made can be staged by both; whichever commits first stores it, and the other's whole commit is then refused, so stage a new object in one of them only ([Where state lives](./where-state-lives.md)).
- **`container.runInScope()` work** opens a scope of its own, which is a request of its own.
- **A command declaring `runsInRequestScope = false`** runs outside any scope and has none.

A scope may call `commit()` any number of times: the unit of work is not a transaction, and each commit writes what is staged when it runs. When the scope ends, the [request-end report](#the-request-end-report) runs, and the identity map, the staged writes and the waiting callbacks are dropped.

### The identity map

Inside one unit of work, a row read twice comes back as the same object. The identity map holds one object per row for each kind of object it is tracked as — every table repository and every relation load over a table share one, so two table repositories over `posts` hand out the same object for one row, while an aggregate repository's roots are its own:

```typescript
// Illustrative — inside a PostController action
const post = await this.posts.findOrFail(1);
const again = await this.posts.findOrFail(1);   // no SQL: the unit of work holds this row

post === again;   // → true
```

- **A key finder of a held row reads it from memory.** `find()` and `findOrFail()` send no SELECT for a held row the read can return, querying only for the relations the read loads; a held row marked retired, read through a view that leaves retired rows out, still sends its SELECT ([Soft deletes](./soft-deletes.md)). `findMany()`, `all()` and a repository query's finishers send their SELECT, and hand back the held object for any row the unit of work already holds.
- **A read never refreshes a held object's columns.** The object keeps the column values it holds, in-memory changes included, whatever the new SELECT returned — so a re-read inside a request never shows another writer's change to them. A relation the read loads is loaded again and replaces the relation property, so the list of related objects is as fresh as the query, while each related object already held keeps its own values ([Relations](./relations.md)). An upsert is the exception: it overwrites the held object's columns with the stored row, its unsaved changes to them included, and takes the stored row as its snapshot ([Upserts](./upserts.md)).
- **The map holds an object until the scope ends,** unless `clear()`, a `chunk()` walk or the rollback of the transaction that first loaded it lets it go ([A transaction owns its work](#a-transaction-owns-its-work)); a row read again after that builds a new object ([Working at scale](./working-at-scale.md)). The row then has two objects, as a row read through a table repository and through an aggregate repository has, and a commit that would write it through both is refused before any SQL ([The refusals before any SQL](#the-refusals-before-any-sql)). Past `database.orm.trackedObjectWarningThreshold` tracked objects, each request scope logs one warning, in every environment; a `null` threshold turns it off.

A repository read outside any request scope is untracked: it builds plain objects the unit of work does not hold, and they cannot be staged.

---

## Staging

The staging verbs record what the next `commit()` writes to an object. Each is synchronous, sends nothing, and is available on both tiers:

| Verb | What the next commit does |
|---|---|
| `stage(object)` | Saves it: an INSERT when the object is new to the unit of work, an UPDATE of its changed columns when this unit of work tracks it |
| `remove(object)` | Removes it: a retirement on a table with the `softDeletes` option, a DELETE on any other ([Soft deletes](./soft-deletes.md)) |
| `hardDelete(object)` | DELETEs its row, on any table |
| `restore(object)` | Saves it with its retirement cleared; a compile error on a table without the `softDeletes` option |
| `unstage(object)` | Nothing: the object is taken out of the next commit, and stays tracked |

### What each call leaves staged

A tracked object holds at most one staged write, and each call leaves it as follows:

| Staged now | `stage()` | `remove()` | `hardDelete()` | `restore()` | `unstage()` |
|---|---|---|---|---|---|
| nothing | save | removal | DELETE | restore | nothing |
| save | save | removal | DELETE | restore | nothing |
| restore | restore (it saves too) | removal | DELETE | restore | nothing |
| removal | save (the removal is cancelled) | removal | DELETE | restore | nothing |
| DELETE | save | removal | DELETE | restore | nothing |

On a table without the `softDeletes` option, a removal is a DELETE too, and `restore()` is refused. A new object — a row from `make()`, an entity your code created — has nothing stored, so the verbs mean less for it: `stage()` and `restore()` stage its INSERT, `remove()` and `hardDelete()` take a staged INSERT back, and removing one never staged does nothing.

A staged object keeps the place it was first staged in when its write changes. That staging order is the order a commit plans objects in, and a table's UPDATEs go out in it.

### What staging refuses

`stage()`, `remove()`, `hardDelete()` and `restore()` classify the object at the call, and every commit classifies it again when it plans, its parts included. Refused, before anything is staged:

- **Another request's object**, tracked or not, with its own [`RequestOwnedObjectError`](../errors.md#requestownedobjecterror) (see [Another request's object](#another-requests-object)).
- **A plain object** — a literal, a copy, a row read with the query builder or outside any request, an entity built outside any request — with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`not-request-owned`). The unit of work tracks only objects that belong to their request: a new row comes from `make()`, and an entity is built inside the request.

  ```typescript
  // Illustrative — inside a PostController action: a copy is a plain object
  this.posts.stage({ ...post, title: 'Draft' });   // refused
  ```

  ```
  The unit of work cannot track a row of table 'posts': it is a plain object, which no repository handed out in this request — a literal, a copy, a row read with the query builder or outside any request scope, an entity built outside any request, or a domain object that does not extend Entity — and the unit of work tracks only objects that belong to their request. Make a new row with make(), find a stored one through its repository, or build the entity, extending Entity, inside the request.
  ```

- **A value read off an object the ORM handed out** — a jsonb document or a list cell of a row, a collection an entity holds — with `UntrackedRowError` (`value-of-another-object`), even when its keys are the table's columns: the value is written with the object it was read off, never as a row or an entity of its own. To store its values as a new row, pass them to `make()`.
- **An object another unit of work of this request tracks** — an in-process command's, or its caller's — with [`CrossRequestEntityError`](../errors.md#crossrequestentityerror): each stages only what it loaded or stored.
- **An object of another table** — one this request loaded, staged or committed through a repository of that table, one whose row a commit of this request deleted there, or a row `make()` made for it — with `UntrackedRowError` (`other-table`), naming the table asked for (`tableName`) and the object's own (`otherTableName`):

  ```
  The unit of work cannot take a row of table 'users' through a repository of table 'posts': an object is written, handed back by persisted(), or given relations by load(), only through a repository of the table it belongs to — the one this request loaded it from, or staged or made it for.
  ```

- **An object held as another mapping of its table** — an aggregate repository's root staged through a table repository, or a table repository's row through an aggregate repository; a root of another aggregate repository class; a `make()` row given to an aggregate repository of its table — with `UntrackedRowError` (`tracked-elsewhere`): an object is written only where it is held. Table repositories over one table, an alias of it included, share their objects, so any of them may stage one.
- **An untracked object of this request already holding a key the database generates** — an identity generated always, or `idPrimaryKey()` — with `UntrackedRowError` (`carries-generated-key`): only a stored row can hold such a key, so change the object the repository loaded instead.

`unstage()` refuses another request's object, and one another unit of work of this request tracks, the same way. It checks no table or mapping: through any repository it takes a staged object out of the next commit, and for an object that is not staged it does nothing.

A key the application can also write — `serial()`, an identity generated by default, a uuid with a default — is not judged at staging: an untracked object of this request holding one is new, and its INSERT meets the stored row at commit. How that collision is reported is on [Table repositories](./table-repositories.md), beside `duplicateOf()`.

---

## `commit()`

A commit is **planned** in memory, with no IO; **run** in its transaction shape; and **applied** to the objects in memory once its writes stand.

- **Commits of one transaction take turns, and so do commits outside any.** Planning, writes and memory application run one commit at a time, in the order commits are called, among the commits of the transaction the calling code runs in — or, outside any transaction, among the commits outside one. Each waits for the preceding turn to finish, however it ended, and plans what is staged when its turn comes, so anything staged later waits for the next commit. After-commit callbacks run once that turn has ended.
- **Commits of different transactions never wait for each other.** Two `transactional()` calls side by side, in a `Promise.all` say, commit independently, as does a commit outside any transaction beside one inside: a commit blocked on a row lock another transaction holds waits in Postgres, which sees both transactions and ends a real deadlock between them with [`DeadlockDetectedError`](../errors.md#deadlockdetectederror), which [`retries`](../transactions.md#automatic-retry) can retry. The writes a commit has planned are its own until it is done with them: a commit running beside it leaves them alone, and a later commit takes those a failed one leaves staged.
- **A `beginTransaction()` handle's locks can still hold a commit up.** A manual handle is not ambient, so code that holds one, and runs in no other transaction, commits as code outside any transaction does, and takes that turn. If the handle holds a row lock that the commit ahead of it in the turn is blocked on, the two wait on each other until a timeout ends one of them — the statement timeout, say — and with none set, for good. Settle the handle before committing: a commit beside an open handle on its writes' connection is refused anyway, with [`ManualTransactionOpenError`](../errors.md#manualtransactionopenerror). Refusing it before it waits is *Not yet implemented*.
- **A commit writes everything staged in its unit of work,** whichever repository and whichever class staged it.
- **A commit with nothing to write makes no round trip.** It still runs, or hands on, the callbacks waiting for it.
- **A commit whose writes fail applies nothing.** When a statement fails, an answer fails its check or the commit's own COMMIT rolls back, the objects in memory are left as they were, and the staged writes and the waiting callbacks stay for the next commit — inside a transaction, until it ends: its rollback drops what was staged or queued inside it, and its COMMIT drops, and reports, what no commit inside it took ([A transaction owns its work](#a-transaction-owns-its-work)). The exceptions are an unknown outcome — a COMMIT sent and its answer lost with the connection, or a lone statement whose connection was lost — and a lone statement whose answer did not match the plan, a lone INSERT whose returned row could not be decoded included, which has taken effect, or may have: each takes its entries out of the staged set and drops its callbacks, so a retried `commit()` writes nothing twice, and a lost COMMIT tracks the inserts whose rows came back as stored ([Lost connections and answers that do not match](#lost-connections-and-answers-that-do-not-match)).

### What a commit writes

- **A new object's INSERT** sends the values it holds, beside the times a `timestamps` table stamps ([Timestamps](./timestamps.md)); a column it leaves out takes its default.
- **A tracked object's UPDATE** sends only the columns whose value differs from the snapshot taken when it was loaded or last committed, beside what the table's options manage — the update time, and on a `versionColumn` table the version, moved on and checked ([Optimistic locking](./optimistic-locking.md)). A staged object with nothing changed sends nothing.
- **Only staged objects are compared.** The unit of work does not write an object you changed and never staged; the request-end report warns of one outside production.
- **Values compare by value.** A jsonb document and an array compare by content, so an edit inside one counts as a change; bytes compare byte by byte; the datetime values (`Instant` and the rest) by their own `equals()`; and a `Date` by its class and the time it holds, as the whole cell or inside a document or an array, since the snapshot keeps a copy of each date. So a date edited in place is written, whether a row's document holds it or a `toRow()` returns an entity's own `Date`, and a date replaced by another of the same class and time is no change. A value object compares by its own `equals()`, so a `Date` inside one compares as that method compares it — by identity, for a `ValueObject`.
- **The plan reads each write shape when it is made** — an aggregate's `toRow()` runs then, more than once for a tracked root — and writes a copy of it, so an edit made while the commit runs changes neither what is written nor the snapshot it leaves. An object staged again while the commit runs stays staged for the next commit.

`PlaceOrderHandler`, from [Aggregate repositories](./aggregate-repositories.md), stages one order with two lines, so its commit plans two statements and runs them in a transaction of its own:

```sql
begin
insert into "orders" ("id", "customer_id", "status", "created_at", "updated_at") values ($1, $2, $3, $4, $5) returning …
insert into "order_lines" ("id", "sku", "quantity", "unit_price", "order_id") values ($1, $2, $3, $4, $5), ($6, $7, $8, $9, $10) returning …
commit
```

### The refusals before any SQL

What the plan can tell it cannot write, it refuses before the first statement is sent. Every statement of a commit is built before the first is sent, too, so the query builder's own refusals come first as well — except for the INSERT of a part whose new owner's id is pending, which is built once the owner's INSERT has returned its key. Refused before any SQL:

- **An object staging refuses** — another request's, a plain one or a value read off one, another unit of work's, one of another table or held as another mapping, or one holding a generated key — classified again as the commit plans it, and a part held where it was not loaded, or held twice ([Aggregate repositories](./aggregate-repositories.md)).
- **A changed key, generated column or version** on a tracked object, and **a value in a new object's version column**, with [`ImmutableColumnChangedError`](../errors.md#immutablecolumnchangederror). Editing a key cell in place counts too: the recorded key is an independent deep copy, including arrays, JSON documents, bytes and dates at every depth. Reads, relation loads, INSERT results and upserts all record keys this way, and rollback preserves that independence. A removal is not checked: a hard delete or soft retirement finds its row by that original recorded key, even when the object now holds another key.
- **A column holding `undefined`**, in a new object's INSERT or a tracked object's UPDATE — a loaded column deleted from a row included — with [`QueryBuildError`](../errors.md#querybuilderror), naming the column and never a value:

  ```
  The query cannot be built: commit() found column 'body' of a row of table 'posts' undefined, and undefined is never a value: leave the property out to let the column take its default, or set it to null for SQL NULL
  ```

  An UPDATE's message offers only the second remedy, "set it to null for SQL NULL", since a column it loaded cannot take its default.
- **One stored row written through two objects**, with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`row-written-twice`), naming the object planned second, never its key. A request holds two objects for a row when it reads the row again after `clear()`, a `chunk()` release or the rollback of the transaction that first loaded it, or through two repositories that each keep their own, such as a table repository and an aggregate repository, and one commit writes a row through one object, since two objects' writes to it can undo each other. A row is its table and the key recorded for its object, compared in the form the server stores it. An object writes its row by an UPDATE — a save, a restore, a retirement — or a DELETE, and by a write of a part it owns; a removed owner's part DELETE writes the rows of the tracked parts its record holds. An INSERT writes no stored row, nor does an object staged with nothing to write, in its row or its parts. Nothing is sent, and what was staged stays staged: unstage one of the objects, or the aggregate that holds it. One case escapes the check: a part row added since its owner was loaded, which the owner's removal deletes even when an object outside the aggregate, such as a table repository's row, changes it in the same commit.
- **Writes for tables on more than one connection**, with [`CommitSpansConnectionsError`](../errors.md#commitspansconnectionserror) (`staged-writes`): one commit is one transaction on one connection. A table without a `connection` option counts as the default connection, and a staged object with nothing to write does not count.
- **A cycle in the write order**, with [`WriteOrderCycleError`](../errors.md#writeordercycleerror) (see [Write order](#write-order)).
- **A `toRow()` that reads another new entity's pending id** through its `getId()`, with `EntityIdentityNotAssignedError` from `voltis/domain` ([The domain model](../../core-concepts/domain-model.md)) (see [Write order](#write-order)).
- **A `versionColumn` row holding no integer**, with [`RepositoryDefinitionError`](../errors.md#repositorydefinitionerror) ([Optimistic locking](./optimistic-locking.md)).
- **A transaction it cannot write into, or a manual one beside it** — one on another connection only, a read-only one, or a `beginTransaction()` handle: see [Transaction shapes](#transaction-shapes).
- **A commit from work a transaction left running once it began to settle**, with [`TransactionSettledError`](../errors.md#transactionsettlederror): see [Work a settled transaction left running](#work-a-settled-transaction-left-running).

What only the database can report — a unique violation, a row gone or changed since it was loaded — surfaces from the statement that meets it ([Checking the answers](#checking-the-answers)).

### Write order

A commit sends its writes in phases, ordered by the foreign keys among its tables:

- **INSERTs first,** a referenced table's before those of the tables that reference it; **then UPDATEs,** in the same table order; **then DELETEs,** part rows included, in the reverse order, so a referencing row goes before the row it references.
- **Within a table, UPDATEs keep staging order.** INSERTs go per repository, in the order each repository's first INSERT was staged: the rows that hold their whole key first, in multi-row INSERTs in staging order, then the others one at a time. A multi-row INSERT takes at most as many rows as 65,535 divided by the columns its table declares, rounded down — 257 rows for a 255-column table — so no statement binds more than the 65,535 parameters one PostgreSQL statement can carry. A repository that declares `duplicateOf()` translations inserts one row per statement, so a unique violation names its object.
- **Each tracked object gets its own UPDATE,** found by the key recorded when it was loaded. A table's removed objects go as one DELETE for a scalar one-column key, whose keys bind as one array however many there are. A composite or array-valued key binds a parameter per key column for each row, so its DELETEs each take at most as many rows as 65,535 divided by the key's columns (32,767 for a two-column key). Each removed owner's part rows go as one DELETE per part table.
- **Tables no foreign key relates go by name** — `schema.name` where a table declares a schema — compared one UTF-16 code unit at a time rather than by locale (`order_items` sorts before `orders`, and capitals before lower case), and reversed in the DELETE phase, so two commits writing the same tables reach them in the same order on every server.
- **Some keys order nothing.** A foreign key declared `deferrable initially deferred` is checked at COMMIT, so it places no table before another; nor does a table's key to itself, so rows of one table that reference each other go in staging order when one repository writes them — stage a parent before its children.
- **A cycle where the order is needed is refused.** When the tables a commit inserts into, or those it deletes from, reference each other in a cycle of foreign keys, the commit fails before any SQL with [`WriteOrderCycleError`](../errors.md#writeordercycleerror), naming the tables. Declaring one of those keys `deferrable initially deferred` takes it out of the order and breaks the cycle; or the writes can be split over two commits inside one `transactional()`. A cycle among tables the commit only updates is ordered by name, since an UPDATE changes no key.

**A new aggregate whose id is pending** — `Identity.pending()`, a key the database fills — has no id until its INSERT returns one. A new owner's parts need nothing: their `via` column is filled from the owner's INSERT in the same commit. But another aggregate's `toRow()` that reads that id through `getId()` fails at plan time with `EntityIdentityNotAssignedError`. Stage and commit the first aggregate, then stage the second, with both commits inside one `transactional()` so they stand or fall together.

### Transaction shapes

A commit picks its shape from what it writes and where it runs:

| Situation | Shape |
|---|---|
| Nothing to write | No round trip. Waiting callbacks and events run now, or join the surrounding transaction, a read-only one included. |
| One statement, outside any transaction | Sent alone, with no BEGIN or COMMIT: a single statement is atomic. A multi-row INSERT is one statement while its rows number at most 65,535 divided by the columns its table declares, and a DELETE over a composite key while they number at most 65,535 divided by the key's columns; past either, the commit sends several ([Write order](#write-order)). |
| Two or more statements, outside any transaction | Run in a transaction of their own, so they stand or fall together — a table's INSERTs, or its DELETEs over a composite key, split under the parameter limit included. The `database.transactions.defaultRetries` setting — `0` in a new app — re-runs the same statements after a deadlock or a serialisation failure. |
| Inside a read-write transaction open on the writes' connection | A **flush**: the statements run in a savepoint scope of their own inside that transaction, and stand or fall with its COMMIT. |
| Inside a read-only transaction open on the writes' connection | Refused before any SQL, with [`CommitInReadOnlyTransactionError`](../errors.md#commitinreadonlytransactionerror), naming the connection and the side. Nothing is applied, and the staged writes and the waiting callbacks stay as they were. |
| Inside transactions on other connections only | Refused before any SQL, with [`CommitSpansConnectionsError`](../errors.md#commitspansconnectionserror) (`ambient-transaction`). |
| Beside a `beginTransaction()` handle open on the writes' connection | Refused before any SQL, with [`ManualTransactionOpenError`](../errors.md#manualtransactionopenerror), inside a read-only transaction too: the handle is checked first. |

A flush writes into the read-write transaction open on the writes' connection — opened by `transactional()` or `db().transaction()` — whether it is the innermost transaction or one further out:

- **Other work waits for a flush.** A statement, a stream's first pull or a new savepoint scope from outside the flush waits until it has released or rolled back, rather than being refused; the flush runs only its own statements and never waits on work outside it ([Transactions — One scope at a time](../transactions.md#one-scope-at-a-time)).
- **A failed flush rolls back to its savepoint.** Nothing is applied, the staged writes and the waiting callbacks stay as they were, and the transaction carries on — unless the failure dooms it, as a lost connection, a deadlock or a serialisation failure does, when the transaction can only roll back.
- **A flush applies at its release,** so code after `commit()` inside the transaction reads the new keys. What it applied is undone if the transaction rolls back ([A transaction owns its work](#a-transaction-owns-its-work)).

A commit inside a transaction on another connection would write apart from it, breaking the atomicity the transaction was opened for, so it is refused:

```
commit() ran inside a transaction on connection 'analytics', but the staged writes belong to connection 'primary': a commit inside a transaction writes through that transaction. Open the transactional() on 'primary', or commit outside it.
```

A commit with writes inside a read-only transaction on their connection — one opened with `readOnly: true`, as every transaction on the read side is, or a `transactional()` nested inside one, which joins it — is refused before anything is sent, since the server refuses that transaction's writes to the application's tables:

```
commit() ran inside a read-only transaction on the read side of connection 'primary', where the server refuses writes to the application's tables, so the commit sent nothing. Stage and commit the writes outside the read-only transaction, or in a read-write transaction (not one opened through db().read).
```

Only the transaction open on the writes' connection is read for its mode: inside a read-write one there, a read-only transaction on another connection, further out or further in, changes nothing. The mode is the one the transaction was opened with, so a transaction its own SQL makes read-only (`SET TRANSACTION READ ONLY`) is flushed into, and the server refuses the writes. A commit with nothing to write is not refused. Stage and commit the writes after the read-only transaction ends — one staged inside it is dropped at its COMMIT, with a warning — or open the transaction without `readOnly: true`.

A commit beside a `beginTransaction()` handle open on the writes' connection — in the frame running the commit, or one it was opened inside — is refused too: the unit of work cannot tell whether its writes belong in that transaction. Settle the handle first, or write through `transactional()`.

### Checking the answers

Every answer is checked against the plan:

- **An UPDATE that affects no row** fails the commit with [`StaleEntityError`](../errors.md#staleentityerror) (`update-affected-no-row`): the row was deleted since this request loaded it or, on a `versionColumn` table, saved by someone since (`versionChecked` says whether the UPDATE also required the version it loaded). Its own transaction rolls back, a flush rolls back to its savepoint, and a lone UPDATE changed nothing. A retirement is the exception: it retires only a live row, so one that finds none is no failure ([Soft deletes](./soft-deletes.md)). The HTTP default handler answers `StaleEntityError` with a 409 ([Exception handling — Database errors](../../core-concepts/exception-handling.md#database-errors--404-and-409)).
- **A unique violation** becomes the written object's repository translation, when a `duplicateOf()` entry matches it; [`UntrackedRowError`](../errors.md#untrackedrowerror) (`primary-key-collision`) for a new object's INSERT colliding on the primary key, recognised by the key's declared constraint name, `<table>_pkey`; or otherwise propagates as [`UniqueViolationError`](../errors.md#uniqueviolationerror) ([Table repositories](./table-repositories.md)).
- **An answer that does not match the plan** — an INSERT returning another number of rows, a row without its whole key, a key twice or keys other than those it sent; an UPDATE affecting more than one row; a DELETE affecting more rows than it named; and, from an INSERT the commit ran on its own, a returned row that cannot be decoded as its table declares its columns — an `int8` beyond `Number.MAX_SAFE_INTEGER` read with `asNumber()`, a temporal value the datetime primitives cannot hold, such as a default of `'infinity'`, an encrypted cell that does not decrypt — fails the commit with [`CommitIntegrityError`](../errors.md#commitintegrityerror), the decode failure, where there is one, as its `cause`. Ordinary use reaches only the decode case, through a declaration that cannot read what its column stores; otherwise a trigger or a rule that changes the targeted rows can. A DELETE that finds rows already gone is no failure. What the commit does next is under [Lost connections and answers that do not match](#lost-connections-and-answers-that-do-not-match).
- **Returned rows are matched to their objects by key,** in the form the server stores the key — a uuid in lower case, an integer in plain decimal — never by position, so a key sent spelled another way the server reads still matches.

### Applying the writes

Once the writes stand — after the commit's own COMMIT, its lone statement, or the flush's release — they are applied to memory:

- **An inserted object** is tracked under its stored key, and a row takes the other values its INSERT returned — its id, its stamps, its defaults, each document and array as a new value, a document's dates as ISO text — except columns your code changed while the commit ran. So a document or an array read off the row before the commit is no longer the row's: read it off the row again. Its snapshot is the row as stored, so a change made while the commit ran is written by a later commit once the row is staged again. `persisted(row)`, through a repository of its table, then hands a table repository's row back typed in full ([Table repositories](./table-repositories.md)).
- **An updated object's snapshot** becomes what was written, with the values the commit wrote itself — a row takes the stamped time and the new version; an entity takes none of them.
- **A deleted object stops being tracked,** and so do the tracked parts deleted with a removed owner ([An object whose row a commit deleted](#an-object-whose-row-a-commit-deleted)). A retired one stays tracked, marked retired.
- **An owner whose parts changed** records the parts it holds now ([Aggregate repositories](./aggregate-repositories.md)).
- **The entries the commit took leave the staged set,** so the next commit does not write them again.

A commit that inserts a row under a key the unit of work already holds another object for — that object's row left the database outside the unit of work — tracks the new object, stops tracking the earlier one, and logs a warning naming the table ([Monitoring](../monitoring.md)).

---

## A transaction owns its work

`transactional(work, options?)` runs `work` in a database transaction on the default connection, or the one its `connection` option names, and never commits the unit of work itself. Staged writes reach the transaction only through a `commit()` inside `work`, which flushes them into it when the transaction is read-write; a read-only one refuses a commit with writes ([Transaction shapes](#transaction-shapes)). Here is `PlaceOrderHandler` from [Aggregate repositories](./aggregate-repositories.md), written over `transactional()` — the shape it takes once the use case needs a transaction option, or more than one commit to stand or fall together:

```typescript
// modules/Orders/Application/Actions/PlaceOrder/PlaceOrderHandler.ts — written over transactional()
import { log } from 'voltis/logging';

import { Handler } from '@shared/Application/Handlers/Handler';
import { Order } from '@modules/Orders/Domain/Entities/Order';
import { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';
import { Money } from '@modules/Orders/Domain/ValueObjects/Money';
import { Sku } from '@modules/Orders/Domain/ValueObjects/Sku';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';
import type { PlaceOrderAction } from './PlaceOrderAction';

export class PlaceOrderHandler extends Handler
{
    public constructor(private readonly orders: OrderRepositoryInterface)
    {
        super();
    }

    public async handle(action: PlaceOrderAction): Promise<string>
    {
        return await this.transactional(async () =>
        {
            const lines = action.lines.map((line) => OrderLine.create(Sku.create(line.sku), line.quantity, Money.create(line.unitPrice)));
            const order = Order.place(action.customerId, lines);

            this.orders.stage(order);
            await this.commit();   // a flush: written inside the transaction, standing at its COMMIT

            return order.getId();
        }, {
            afterCommit: (orderId) =>
            {
                log().channel('Orders').info('Order placed', { orderId: orderId });
            },
        });
    }
}
```

```sql
begin
savepoint "voltis_savepoint_1"
insert into "orders" …
insert into "order_lines" …
release savepoint "voltis_savepoint_1"
commit
```

Its options are every transaction option — `isolation`, `retries` and the rest ([Transactions — Options](../transactions.md#options)) — plus `connection` and `afterCommit`, which are taken out before the transaction opens, so a nested `transactional()` compares only real transaction options with the one it joins. [The application layer](../../core-concepts/application-layer.md) covers the options, nesting and retries; the rules below are how the transaction and the unit of work divide the work.

What the transaction owns:

- **A staging belongs to the transaction open on its object's own connection** — the only one a commit could write it into. A staging made inside a transaction on another connection only belongs to none, and waits for the next commit like one made outside any transaction.
- **A callback queued with `afterCommit()` belongs to the innermost transaction,** since a callback names no connection.
- **Only a commit that runs in the transaction takes what belongs to it.** A commit from code that does not run in the transaction — a `Promise.all` sibling started beside `transactional()`, say — writes what was staged outside any transaction and runs the callbacks queued outside one, and leaves the transaction's staging and callbacks for its own commit, or for the drop at its COMMIT, or the rollback. Taken from outside, a write would be made on another connection and stand after the transaction rolled back.
- **A `commit()` inside a read-write transaction writes the transaction's staged work into it** and hands its callbacks to the transaction's COMMIT. Inside a read-only one a commit with writes is refused, so what the work stages there is dropped at its COMMIT.
- **What no commit inside took is dropped when the COMMIT is sent,** whether it is acknowledged or its answer is lost, and reported on the `Database` channel in every environment — the writes by table and count, the callbacks by count — so a later commit never writes it outside the transaction it belongs to.
- **A rollback drops it silently** — the transaction's rollback, a COMMIT the server refuses (a `deferrable initially deferred` key that fails at COMMIT, say), or a savepoint scope's rollback, a released inner scope's work included — and puts back the entry each object held before. It also undoes an `unstage()` or a `discard()` the work made.
- **The transaction's own rollback lets go of the objects first loaded through it** — those that reads of tables on its connection, which run in it, first built while it was open: a finder's, a query's or an upsert's, a relation's rows, an aggregate's parts. Each leaves the identity map and keeps its record, as after `clear()`, so a later read of its row builds a new object from what the database holds then. This happens whenever the transaction itself rolls back — an attempt before a retry, the last attempt, one never retried, a COMMIT the server refuses — but not at a savepoint scope's rollback, such as a nested `transactional()` that fails inside one that goes on, nor at a COMMIT that stands or whose answer was lost. An object not first loaded through it — held when it began, or loaded meanwhile by other work of the request outside it — stays, with whatever the work changed on it. A read or an upsert the work started and did not await, whose rows come back after the transaction has begun to settle, tracks nothing, so no such object is left for a retry to meet ([Work a settled transaction left running](#work-a-settled-transaction-left-running)). The request-end report no longer sees the objects let go.
- **Work staged or queued before the transaction began is untouched** by its COMMIT and its rollback, and waits for the next commit, inside or after — unless a `commit()` inside takes it, since a commit writes everything staged and takes every waiting callback. Then it is written into the transaction, and lost with it if it rolls back, with a warning for the writes ([What to watch](#what-to-watch)).
- **Each retried attempt owns only its own staging.** A failed attempt's staging is dropped with its rollback, and the next attempt stages again when `work` runs again. The objects it first loaded are let go of with that rollback, so the next attempt reads them afresh; its edits to any other object in memory are not undone ([What to watch](#what-to-watch)).
- **Work it started and did not await is refused once it begins to settle,** at a staging, `unstage()`, `discard()`, `afterCommit()` or `commit()` that would belong to it, and for the rows of a read or an upsert it started that come back by then, with `TransactionSettledError`; `clear()` is not refused ([Work a settled transaction left running](#work-a-settled-transaction-left-running)).

A forgotten `commit()` is the mistake this catches:

```typescript
// Illustrative — inside PlaceOrderHandler.handle, with no commit inside work
return await this.transactional(async () =>
{
    this.orders.stage(order);   // staged inside the transaction…

    return order.getId();       // …and dropped when its COMMIT is sent
});
```

```
The transaction on 'primary' committed with 1 staged write that no commit() inside it took, so it was never written and is dropped. Call commit() inside transactional() before its work returns.
```

Inside a read-only transaction, which refuses a commit with writes, the warning gives the other remedy:

```
The transaction on 'primary' committed with 1 staged write that no commit() inside it took, so it was never written and is dropped. The transaction was read-only, and refuses a commit with writes: stage and commit the write after it ends, or in a read-write transaction.
```

When the scope that staged or queued the work ends before the transaction's COMMIT — an in-process command's scope, or `runInScope()` work inside its caller's transaction — that scope's end drops it instead, and the [request-end report](#the-request-end-report) counts it if the scope completed.

### When the transaction rolls back after a flush

A flush applied its writes at its release: new keys, stamps, versions and snapshots. If the transaction, or a savepoint scope around the flush, later rolls back — a retried attempt and a COMMIT the server refuses included — those changes to memory are undone: pending ids go back to pending, inserted objects are new again — a row giving back the key and the values its INSERT returned — updated objects take back their earlier snapshots, and deleted objects are tracked again — back in the identity map only if the deletion took them out of it, so one that `clear()`, a `chunk()` release or a rolled-back transaction had let go of stays out. When the rollback is the transaction's own, the objects first loaded through it then leave the identity map too, so the next read of their rows, a retried attempt's included, builds them afresh; a savepoint scope's rollback lets none go. The rows the flush took from the staged set are **not** staged again, and the callbacks it handed to the COMMIT are discarded, so code that retries by hand stages again.

The undo runs while the request lives: a command called in-process that committed inside its caller's transaction, and ended before that transaction rolled back, has its changes undone, so its caller never holds a key the database does not. A scope that is a request of its own — a `runInScope()` call — keeps what it applied once it has ended, since nothing may read its objects by then.

### Work a rolled-back savepoint scope left running

While the transaction is open, work a savepoint scope started and did not await cannot change what the transaction owns once that scope has rolled back. A staging verb on an object of the transaction's connection, `unstage()` of a staged object, a `discard()` with something to drop, and `afterCommit()` are refused before anything changes, with [`SavepointScopeConflictError`](../errors.md#savepointscopeconflicterror) (`scope-ended`). With nothing to change, `unstage()` and `discard()` do nothing; and a staging verb or an `unstage()` for an object of another connection, or a `discard()` that drops only writes for another connection and no callbacks, stands apart, unrefused. Await everything a scope starts before it returns ([Transactions — One scope at a time](../transactions.md#one-scope-at-a-time)).

### Work a settled transaction left running

Once a transaction has begun to settle — its COMMIT or ROLLBACK under way — work it started and did not await can no longer make a change to the unit of work that would belong to the transaction. These calls from it are refused before anything changes, with [`TransactionSettledError`](../errors.md#transactionsettlederror) (`work: "unit-of-work change"`), which names the connection and how the transaction settled (`settledOutcome`):

- a staging verb on an object of the transaction's connection, and `unstage()` of a staged object of that connection;
- `afterCommit()`, while the transaction is the innermost one the calling code runs in;
- a `discard()` that finds a staged write on that connection, or a waiting callback while the transaction is the innermost;
- a `commit()` whose writes go through that connection, or one with nothing to write that would hand on waiting callbacks while the transaction is the innermost — refused once it is planned, before any SQL.

```
An object was staged, removed, restored or unstaged, the staged writes committed or discarded, or an after-commit callback queued, by work the transaction on connection 'primary' started and did not await, after that transaction had settled — it committed. Work a transaction starts and does not await cannot change the unit of work once the transaction has settled: a commit, from that work or a later one, would write what is staged, and run what is queued, outside the transaction. Await everything the transaction's work starts before the work returns.
```

The rows of a repository read or an upsert the work started and did not await are refused too, with `work: "tracked read"`, when they come back after the transaction has begun to settle. The statement ran inside the transaction, so the rows show what the transaction had changed, which a rollback undoes; tracked, they would be handed out by later reads and written back by a later commit. The refusal is the read's own failure, so a `Promise.all` that has already rejected absorbs it; nothing is tracked, and an upsert's write stands or falls with the transaction:

```
The rows of a repository read or an upsert came back, after the transaction on connection 'primary' had settled — it rolled back — from a read it started and did not await. The read ran inside the transaction, so the rows show what the transaction had changed, which a rollback undoes; they are not tracked. Await everything the transaction's work starts before the work returns.
```

A read that began after the transaction settled ran on a pooled connection and is tracked like any read, and so is a read of a table on another connection, which never ran in the transaction.

It holds after a COMMIT and after a ROLLBACK, for `transactional()` and `db().transaction()` alike, and for a failed attempt of a retried `transactional()`, whose leftover work is refused while the next attempt runs — a commit from it takes nothing the next attempt staged, so it writes nothing. Once the whole transaction has begun to settle, a rolled-back savepoint scope's leftover work is refused this way too, not with `SavepointScopeConflictError`. `clear()`, which writes nothing and drops no staged write, is not refused, nor is a staging or an `unstage()` for an object of another connection. What was staged before the transaction stays staged for the next commit, and a statement the leftover work sends still runs, outside the transaction, on a pooled connection ([Transactions — One scope at a time](../transactions.md#one-scope-at-a-time)). Await everything a transaction's work starts before the work returns.

---

## After-commit callbacks

`afterCommit(callback)` queues work that should happen only once the writes stand — a notification, a log line, a cache refresh. Queue it before the commit that should carry it:

```typescript
// Illustrative — PlaceOrderHandler.handle, outside any transaction
const orderId = order.getId();

this.orders.stage(order);
this.afterCommit(() =>
{
    log().channel('Orders').info('Order placed', { orderId: orderId });
});

await this.commit();   // writes the order and its lines, then runs the callback

return orderId;
```

- **Each commit captures its eligible callbacks when it plans its writes.** A callback queued while its SQL runs waits for another commit. Each queued call is its own entry, so one function queued twice runs twice, and a later call of the same function stays with the later commit.
- **Outside any transaction, a commit runs them before `commit()` resolves,** one at a time in the order they were queued, each awaited. A commit with nothing to write runs them too.
- **A callback may stage and await a follow-up commit.** Its original commit has finished writing and applying its objects, so the follow-up can take its turn. Other commits in the same unit of work can also write while a callback waits; the original `commit()` still waits for its own callbacks to finish.
- **A failing callback outside any transaction** follows the `database.transactions.afterCommitHookFailure` setting. Under `"log"`, the default, it is logged at error and the rest run. Under `"throw"`, the queue stops at the failing one, the callbacks after it are dropped and never run, and `commit()` rejects with [`AfterCommitHookError`](../errors.md#aftercommithookerror) though its writes stand. A unit-of-work `commit()` has no per-call override.
- **Inside a transaction, a commit hands its callbacks to the transaction's COMMIT.** They run after the outermost COMMIT under that transaction's `afterCommitHookFailure` mode, its per-call override included, and are discarded if it rolls back ([Transactions — Hooks](../transactions.md#hooks--aftercommit-and-afterrollback)).
- **A callback queued inside a transaction is withdrawn when the work that queued it rolls back,** before a commit takes it — so a retried attempt that queues it again runs it once — and dropped and reported at the COMMIT when no commit inside took it.
- **`transactional()`'s `afterCommit` option** is queued when `work` returns, receives what `work` returned, and runs once after the outermost COMMIT, after the callbacks the commits inside `work` handed over. A rolled-back or retried attempt discards it, and a failure follows the transaction's mode.
- **A commit that does not stand leaves its captured callbacks waiting** for the next commit — except one whose outcome is unknown, or whose lone statement's answer did not match the plan or could not be decoded, which drops only its captured callbacks. Callbacks queued while it ran stay waiting for their own commit ([Lost connections and answers that do not match](#lost-connections-and-answers-that-do-not-match)).
- **A callback no commit takes never runs.** Queued outside any transaction and still waiting when the scope completes, it is reported by the [request-end report](#the-request-end-report):

  ```
  The unit of work ended with 1 after-commit callback still waiting, so it never ran: afterCommit() runs a callback after the next commit(), and no commit followed it. Call commit() after queuing a callback, or pass it as transactional()'s afterCommit option.
  ```

Code that owns the transaction uses the `afterCommit` option; code that only stages and commits inside it uses the method.

---

## Events

A commit hands on events as well as callbacks. Once its writes stand, its hooks run in a fixed order:

1. the callbacks queued with `afterCommit()`;
2. the domain events of the aggregates it wrote or tracks, in the order they were staged, each aggregate's oldest first, stamped with its id;
3. the events declared on the call, `commit({ events })`: an array, checked before any SQL and copied as the commit is planned, or a function called once the writes stand.

They follow the same rules as the callbacks. Outside any transaction they run before `commit()` resolves, under `database.transactions.afterCommitHookFailure`. Inside a transaction they join its COMMIT, and a rollback takes them back: declared events are dropped, and domain events return to their aggregates, unstamped, for the next commit. A commit whose outcome is unknown drops them: a commit that lost its connection counts them in its warning, while a mismatched answer raises `CommitIntegrityError` with no count, and a lost COMMIT of a transaction around it runs nothing queued for that COMMIT.

The behaviour itself is on [Events — Domain events](../../events/domain-events.md) and [Events after a commit](../../events/events-after-a-commit.md).

A job queued with `queue()` does not wait for a `commit()`: it stands or falls with the transaction around the call, and outside any transaction it is queued at the call ([Queueing](../../queue/queueing.md)).

---

## `discard()` and `clear()`

- **`discard()` drops the staged writes and the waiting callbacks** without touching the database. Tracked objects stay tracked, with the changes made to them in memory, so staging one again writes it. Inside a transaction, a rollback of the work that discarded puts back what it dropped: each write if the transaction open on its object's connection rolls back, the callbacks if the innermost transaction does.
- **`clear()` drops the identity map,** for a long loop that loads and commits in batches: the unit of work stops holding what it loaded, and a row read again builds a new object. Each object keeps its record, so one the loop kept still commits as an UPDATE of its changes when staged again — though never in a commit that also writes its row through the new object, which is refused before any SQL ([`UntrackedRowError`](../errors.md#untrackedrowerror), `row-written-twice`) — and the waiting callbacks stay queued for the next commit.
- **`clear()` is refused while writes are staged,** with [`StagedWritesPendingError`](../errors.md#stagedwritespendingerror): the staged set holds the objects its writes belong to until a commit writes them, so clearing would let none of them go.

  ```
  clear() was refused: 2 staged writes have not been committed, and the staged set holds the objects they belong to until a commit writes them, so clearing would let none of them go. Call commit() or discard() first.
  ```

To abandon work on purpose, call `discard()` and then `clear()`. `discard()` alone leaves the edited objects in the identity map, and the request-end report counts them as changed but never staged:

```typescript
// Illustrative — inside a controller action, after editing and staging a loaded post
this.discard();   // the staged writes and waiting callbacks go
this.clear();     // the edited post goes too, so nothing is reported
```

A `chunk()` walk needs no `clear()`: it lets each batch go before reading the next ([Working at scale](./working-at-scale.md)).

---

## Outside a request, and after one

The unit of work belongs to the calling code's request scope, so code that runs outside one, or after its own has ended, meets it differently:

| Call | Outside any request scope | After its scope has ended |
|---|---|---|
| A tracked read — a finder, a query finisher that hands back rows, `load()`, `chunk()`, an upsert | Tracks nothing: a read hands back plain objects that cannot be staged | Refused before it sends anything; one whose scope ends mid-statement is refused once its rows are back |
| `stage()`, `remove()`, `hardDelete()`, `restore()`, `unstage()` | Refused (`no-scope`) | Refused (`scope-ended`) |
| `afterCommit()`, `versionOf()`, `expectVersion()` | Refused (`no-scope`) | Refused (`scope-ended`) |
| `commit()`, `discard()`, `clear()` | Do nothing, since nothing can have been staged, apart from `commit()` handing on the events declared on it: at once, or, inside a transaction, after its COMMIT | Refused (`scope-ended`) |
| `transactional()` | Runs a plain transaction, inside which `commit()` writes nothing and holds the events declared on it for the COMMIT, and staging is refused | Refused (`scope-ended`) |

Each refusal is [`UnitOfWorkUnavailableError`](../errors.md#unitofworkunavailableerror), naming the call; a repository query's `count()` and `exists()` track nothing, so neither is refused. Outside a scope means a module's `boot()`, the `serve` process, a command declaring `runsInRequestScope = false`, or a unit test that opened none; the `no-scope` message points at `container.runInScope(...)`, which opens a scope of its own ([Where state lives](./where-state-lives.md)). After a scope has ended means a promise or a timer that outlived its request:

```typescript
// Illustrative — inside a PostController action: work nothing awaits
setTimeout(() =>
{
    this.posts.stage(this.posts.make({ authorId: 7, title: 'Later', slug: 'later', body: '…' }));   // refused
}, 1_000);
```

```
stage() ran after the request scope it belongs to had ended, or was still running when it ended: a promise or timer outlived the HTTP request, console command or job that started it, and that scope's unit of work is gone. Await the work before the handler, command or job returns.
```

A late upsert is refused before it writes anything, and one whose scope ends while its statement runs is refused once its row is back, by when its write stands. So is a `commit()` nothing awaited whose scope ends while it runs: refused before any SQL when it has sent nothing, and once its statements are back otherwise, by when its writes stand — or, inside a transaction, stand or fall with it. Nothing is applied to the request's objects, its callbacks and events are dropped, and a warning counts what it sent and dropped; a commit whose connection was lost, or whose lone statement's answer did not match, keeps its own error. A `transactional()` call nothing awaited is refused too, with a warning: when its work would start in the ended scope, or returns into it, its transaction rolls back (a nested call's savepoint), and neither its `afterCommit` option nor its `events` runs; when the scope ends while its COMMIT is in flight, its writes stand, and the callbacks and events the unit of work queued in the transaction are dropped. The same drop applies to any transaction committed after the request it settles in has ended, one opened with `db().transaction()` included, whose own hooks still run. `make()` still hands back a row after the scope has ended — a plain one no request owns — while staging it is refused (`scope-ended`), and an object the ended request handed out refuses every read of its data with `RequestOwnedObjectError` (`request-ended`). Await the work before the handler or command returns.

Used before the Database module has booted — in a script that never instantiated the application — a repository, `transactional()`, and inside a request scope the other commit methods, fail with `GlobalServiceNotBoundError` from `voltis/container`. Outside any scope, `commit()`, `discard()` and `clear()` never reach that far, which is what lets a handler's unit test run with nothing booted ([The application layer](../../core-concepts/application-layer.md)). Nor does `afterCommit()`, which is refused there with `UnitOfWorkUnavailableError` (`no-scope`), booted or not.

---

## Lost connections and answers that do not match

When a commit's connection is lost, what it does depends on whether its writes could stand; where it cannot tell, it chooses never to write anything twice:

- **Lost before the commit's own COMMIT** — at BEGIN, or while its statements run — the transaction certainly rolled back: nothing is applied, nothing is cleared, and [`ConnectionLostError`](../errors.md#connectionlosterror) propagates, unretried. The writes and the callbacks stay waiting, so the next commit writes them again.
- **A COMMIT known never to have been sent** — the connection already gone — is a certain rollback too, with the same result.
- **A COMMIT sent and its answer lost,** after every statement ran, has an unknown outcome. Its callbacks and events are dropped, a warning is logged, and `ConnectionLostError` propagates. In memory:
  - The commit's entries leave the staged set, so a retried `commit()` writes nothing twice.
  - Inserts whose rows came back are tracked as stored, so one that never landed fails with `StaleEntityError` on its next update.
  - Updated and removed objects stay as they were, so staging them again writes them again. That is harmless if the first write stood, except on a table with the `versionColumn` option: there the UPDATE still requires the version the object was loaded with, so if the first write stood it fails with `StaleEntityError` (`update-affected-no-row`).
  - An owner whose parts changed records both the parts it held and those it holds now, so a part it removed is deleted again when the owner is next written, harmlessly if its row is already gone.
- **A lone statement whose connection was lost** is an unknown outcome too: its entries are cleared, its callbacks and events dropped and a warning logged, but nothing it inserted is tracked — so staging a new object again may insert it twice, if the first INSERT landed.
- **Inside a transaction**, a flush whose connection is lost dooms the transaction, which rolls back: what the work staged inside it is dropped, what earlier flushes inside it applied is undone, and what was staged before waits for the next commit. When the transaction's own COMMIT is sent and its answer lost, what the flushes inside it applied is kept, since the work may stand, and what no commit inside took is dropped and reported as for any COMMIT.

An answer that does not match the plan ([`CommitIntegrityError`](../errors.md#commitintegrityerror)) is handled by where the statements ran:

- **Inside a transaction** — the commit's own, or a flush's savepoint — the writes roll back and stay staged (`rolledBack: true`). A returned row that cannot be decoded there fails the commit with the decode failure itself — [`UnrepresentableNumericValueError`](../errors.md#unrepresentablenumericvalueerror), [`UnrepresentableTemporalValueError`](../errors.md#unrepresentabletemporalvalueerror) or [`ColumnDecryptionError`](../errors.md#columndecryptionerror) — rolled back the same way, its writes still staged and its callbacks waiting.
- **A lone statement** has taken effect, or may have, and cannot be rolled back (`rolledBack: false`) — a lone INSERT whose returned row cannot be decoded among them, with the decode failure as the error's `cause`. Its entries leave the staged set and its callbacks and events are dropped, as a lost commit's are. Nothing is applied either way, so after a lone INSERT the object stays new, and staging it again inserts it again. Find the rows through the repository rather than staging the objects again — except for an aggregate whose part's INSERT ran alone: a read hands back the owner the request holds, still holding the part, and staging it inserts the part again. Call `clear()`, read the owner again, and stage the object that read builds.

The lost-COMMIT warning and the transaction-layer lines are on [Monitoring](../monitoring.md), and the transaction's own rules for a lost COMMIT on [Transactions — Commit, rollback, and the one genuine ambiguity](../transactions.md#commit-rollback-and-the-one-genuine-ambiguity).

---

## An object whose row a commit deleted

A commit that deletes an object's row — `hardDelete()`, `remove()` on a table without the `softDeletes` option, or a removed owner's DELETE taking its parts with it — stops tracking the object, which is new to the unit of work again. The request remembers the deletion, and where the row was deleted from — its table, and the kind of object it was tracked as there: a rollback that undoes the deletion, or a later commit that inserts the row again, withdraws the memory, and `clear()` keeps it. What staging such an object through a repository of that place does depends on its key:

- **On a table whose key the application assigns**, the object is new again: `stage()` and `restore()` insert its row again under the same key, and `remove()` and `hardDelete()` do nothing.
- **On a table whose key the database generates**, that key cannot be inserted again, so staging the object — `stage()`, `remove()`, `hardDelete()` or `restore()`, at the call or when a later commit plans it, or as a part its owner holds again — is refused with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`deleted-by-commit`).
- **On either kind of key**, `versionOf()`, `expectVersion()` and `persisted()` there refuse it the same way: it has no stored columns or version left.
- **Through a repository of another table, or of another mapping of its table**, staging it, `versionOf()`, `expectVersion()`, `persisted()` and `load()` refuse it as they refuse any object placed elsewhere: `UntrackedRowError`, `other-table` or `tracked-elsewhere`.

To store a deleted row's values again, create a new object.

---

## The request-end report

When a request scope ends `completed`, its unit of work logs what it found left over, as warnings on the `Database` channel naming counts and tables, never a value:

| Warning | When |
|---|---|
| Staged writes never committed, by table | in every environment |
| After-commit callbacks no commit took | in every environment |
| Tracked objects changed but never staged, by table | outside production, and in production when `database.orm.warnUnstagedChangesInProduction` is `true` |

Production means `app.environment` is `"production"`. The never-committed warning names both ways out:

```
The unit of work ended with 1 staged write that was never committed, so nothing staged was written. Call commit() to write staged changes; to drop them on purpose, call discard() and then clear().
```

An object counts as changed when its write shape differs from its snapshot, or the parts it owns differ from those it owned. The exact lines, with their context fields, are on [Monitoring — Unit-of-work signals](../monitoring.md#unit-of-work-signals).

The report runs when the scope's store is disposed: at an HTTP request's end, or a streamed response's settlement; at a console command's end; at an in-process command's own end; and when `container.runInScope()` work settles.

What stays silent:

- **A failed scope.** Its staged writes and callbacks were abandoned on purpose. A scope fails on a throw from its route handler or command — even one a middleware answers around `next()`, or the controller's or command's own exception handler renders — and on any other throw that reaches the kernel, HTTP exceptions included; on a client disconnect or a shutdown that cuts the request off, even one already aborted before dispatch, with no throw at all; and on a streamed response's producer failure. An unmatched route, a returned 500, a non-zero exit code, and a handler that returns normally though its client went away end `completed`.
- **The parts of a staged root,** at any level: they are written with it.
- **Objects released by `clear()` or by `chunk()`, or let go by the rollback of the transaction that first loaded them,** so a kept object changed after its release and never staged goes unwarned.
- **A scope nobody disposes.** A frame opened with `RequestScope.run()` reports only if the code that opened it disposes its store; a command declaring `runsInRequestScope = false` has no unit of work at all.

**The known gap:** a middleware's own throw that an outer middleware catches is not recorded, so the scope ends `completed` and the report runs as for a completed request. TODO: record it as a failure (*Not yet implemented*).

---

## Another request's object

Every object the ORM hands out inside a request — a loaded row or entity, its relation rows and parts, a `make()` row, an upserted row, an entity constructed there — belongs to that request, and a unit of work holds only its own request's objects:

- **Every call that takes an object refuses another request's,** tracked or not, with its own [`RequestOwnedObjectError`](../errors.md#requestownedobjecterror): `stage()`, `remove()`, `hardDelete()`, `restore()`, `unstage()`, `versionOf()`, `expectVersion()`, `load()` and `persisted()`, and the commit's planning of every root and part. It is refused at the call, before any SQL, and never enters this request's unit of work, so no later commit is blocked by it.
- **[`CrossRequestEntityError`](../errors.md#crossrequestentityerror) is for the same request:** an object another unit of work of this request tracks — an in-process command's, or its caller's — since each stages only its own.
- **A plain object is refused at staging** (`UntrackedRowError`, `not-request-owned`), and so is a value read off an object the ORM handed out (`value-of-another-object`), so everything a unit of work tracks is its request's own, as a row or an entity of its own.

The object refuses outside its request on its own as well — every read of its data and every write, from another request, from code no request runs, and after its request has ended; its `then` answers `undefined` there instead, so awaiting it is harmless. [Where state lives](./where-state-lives.md) has the whole contract: what counts as a request, copying data out with `copyOf()`, in-process commands and `runInScope()`.

---

## What to watch

- **`transactional()` does not commit for you.** Writes staged inside `work` reach the transaction only through a `commit()` inside it; without one they are dropped at the COMMIT, with a warning. Call `commit()` before `work` returns — except in a read-only transaction, which refuses a commit with writes: stage and commit them after it ends.
- **A callback queued after the last commit never runs.** `afterCommit()` waits for the next `commit()`. Queue it before the commit that should carry it, or use `transactional()`'s `afterCommit` option.
- **A re-read does not refresh columns.** Reading a row the unit of work already holds hands back the held object with its in-memory column values; only the relations the read loads are fresh. Read what another writer changed in a fresh request, or through the query builder, which tracks nothing.
- **A rollback after a flush does not stage again.** What a commit inside a transaction took is lost with it if the transaction rolls back, though the objects are put back. With `retries`, `work` runs again and stages again what it staged itself; code that retries by hand must stage again too. A write staged before the transaction is not staged again, so a retried attempt succeeds without writing it: stage inside `work`. A rollback that undoes such a write logs a warning on the `Database` channel, with the writes by table and count.
- **An object held from before an attempt keeps its edits.** A rollback undoes an attempt's staging, and lets go of the objects the attempt first loaded, so the next attempt reads them afresh. It does not undo the values `work` set on an object not first loaded through the attempt — one the request held when the attempt began, or that other work of the request loaded meanwhile outside it — and a read inside the next attempt hands that object back, edited, with any relation the failed attempt loaded onto it still holding that attempt's objects until a read loads it again. Load inside `work` the objects it changes, or make the edits a retried `work` makes to a held object safe to apply twice: set a value rather than build on the one the object holds, by incrementing or appending to it. Restoring those edits on a rollback is *Not yet implemented*.
- **Do not carry a failed attempt's objects into the next.** One the failed attempt first loaded has been let go of, so a read in the next attempt builds a second object for its row, while the kept one still holds the failed attempt's edits and its record: staging it writes them, and a commit that would write the row through both is refused (`row-written-twice`).
- **Do not stage a new object again after an unknown outcome.** After a lost connection on a lone statement, a lone statement's mismatched answer, or a lone INSERT whose returned row could not be decoded, its INSERT may have landed: find the row through the repository instead — for an aggregate's part, call `clear()` first and read the owner again, since a read would hand back the owner the request holds.
- **After a lost COMMIT, find a versioned object again before retrying.** On a `versionColumn` table, an updated object still holds the version it was loaded with, so the commit that writes it again fails with `StaleEntityError` if the first write stood. Find it again in a fresh request.
- **Keep `toRow()` free of side effects.** It runs when the commit is planned, and more than once for a tracked root.
- **Await what a request starts.** A promise or a timer that outlives its request is refused at its next unit-of-work call (`scope-ended`), and the objects it holds refuse every read of their data.
- **Await what a transaction's work starts.** Work a transaction starts and leaves running is refused, with `TransactionSettledError`, at a staging, `unstage()`, `discard()`, `afterCommit()` or `commit()` that would belong to the transaction once it has begun to settle, and for the rows of a read it started that come back by then ([Work a settled transaction left running](#work-a-settled-transaction-left-running)).
- **`discard()` keeps the edits.** To abandon work on purpose, call `discard()` and then `clear()`, or the report counts the edited objects as never staged.

---

## Related

- [The application layer](../../core-concepts/application-layer.md) — the commit methods on every base, `transactional()`'s options, nesting and retries, and testing a handler with no database.
- [Table repositories](./table-repositories.md) — `make()`, `persisted()`, the finders and the staging verbs on tier 1, and how a primary-key collision and a `duplicateOf()` translation are reported.
- [Aggregate repositories](./aggregate-repositories.md) — roots with owned parts, `toDomain()` and `toRow()`, and what a commit writes for a part.
- [Where state lives](./where-state-lives.md) — what is per request and what is process-wide, request-owned objects, `copyOf()`, in-process commands and `container.runInScope()`.
- [Transactions](../transactions.md) — the transactions a flush writes into: savepoints, one scope at a time, hooks and the lost COMMIT.
- [Monitoring](../monitoring.md) — the request-end report, the transaction-end warnings and the lost-commit warning, with their context fields.
- [Events](../../events/index.md) — what a commit releases and delivers, and to whom.
- [Queueing](../../queue/queueing.md) — a job queued inside a transaction, which stands or falls with it.
- [Working at scale](./working-at-scale.md) — how much a request holds, `chunk()` and `clear()` for long walks, the tracking warning, and what a commit costs.
- [Errors — Unit-of-work and repository errors](../errors.md#unit-of-work-and-repository-errors) — the reference entry for every refusal on this page, with its code and fields.
