# Safety

The ORM writes through the query builder and the Database module's SQL foundation, so it keeps every guarantee they keep, and adds its own around requests and the objects it hands out. This page states each guarantee in a sentence or two and links the page that owns it, where its rules, its refusals and its limits are written out. Read it as a checklist: what the framework holds for you, and what stays your application's.

---

## Values are bound, never spliced

- **Every value travels as a bound parameter.** Every read, write and upsert a repository or a commit sends is a query builder statement, so a key, a cell or a match value reaches the server as a parameter, never as SQL text ([Database overview](../index.md), [Running queries — Parameters](../running-queries.md#parameters)).
- **A value is judged before it is sent.** A string holding a lone surrogate, which has no UTF-8 form, or a NUL character, which PostgreSQL stores in no text, is refused before any SQL, so it never aborts a transaction ([Values and types — Unicode and encoding](../values-and-types.md#unicode-and-encoding)).
- **A key a text, uuid or integer key column cannot hold finds nothing.** A finder that meets a scalar key the server could not read as that column's type — an integer out of range, a malformed uuid, text holding a NUL or a lone surrogate — treats it as not found, with nothing sent, rather than sending a statement the server refuses. So does one that meets a key cell on such a column that is not a string, a number, a bigint or a boolean — an array, as `request.query.get()` hands back for `?id[]=1&id[]=2`, a `Date`, bytes — whatever its string form ([Table repositories — How keys are matched](./table-repositories.md#how-keys-are-matched)).

---

## Writes reach the row they were loaded from

- **An UPDATE or a DELETE selects its row by the key recorded when the object was loaded,** and a commit refuses, before any SQL, an object whose key, generated column or version was changed by hand ([Errors — `ImmutableColumnChangedError`](../errors.md#immutablecolumnchangederror)). So a commit cannot write one object's values to another row.
- **A commit checks the database's answers.** The rows an INSERT returns are matched by key, and an UPDATE or a DELETE that touched more rows than it named fails the commit with [`CommitIntegrityError`](../errors.md#commitintegrityerror), with nothing applied to the objects in memory and the writes rolled back where they ran in a transaction. A lone INSERT whose returned row cannot be decoded as its table declares its columns fails the same way, its write no longer staged, since the INSERT has stood or may have, so a retried `commit()` writes nothing twice ([The unit of work — lost connections and answers that do not match](./unit-of-work.md#lost-connections-and-answers-that-do-not-match)).
- **An object is written only through its own table.** Staging an object through a repository of another table — one this request loaded, staged or committed through a repository of that table, or a row `make()` made for it — is refused before any SQL, naming both tables, so one table's row is never written into another ([The unit of work — What staging refuses](./unit-of-work.md#what-staging-refuses)).
- **A commit writes a row through one object.** When the request holds two objects for one row — read again after `clear()`, a `chunk()` release or the rollback of the transaction that first loaded it, or through two repositories that each keep their own, such as a table repository and an aggregate repository — a commit that would write the row through both is refused before any SQL ([`UntrackedRowError`](../errors.md#untrackedrowerror), `row-written-twice`). The check does not reach a part row added since its owner was loaded: the owner's removal deletes it even when an object outside the aggregate, such as a table repository's row, changes it in the same commit ([The unit of work — The refusals before any SQL](./unit-of-work.md#the-refusals-before-any-sql)).
- **Only declared columns are written.** A property a row carries that its table does not declare as a column is never written, and a tier-2 `toRow()` that returns one is refused; a schema validated from the request is what keeps unwanted columns out of a write ([Table repositories](./table-repositories.md), [Aggregate repositories](./aggregate-repositories.md)).

---

## No key rewrites a prototype

- **A stored JSON document cannot carry a prototype.** `json` and `jsonb` cells are parsed with their own `__proto__` and `constructor.prototype` keys removed ([`PrototypeSafeJson`](../../utilities/prototype-safe-json.md), [Values and types](../values-and-types.md)).
- **No declared name lands on a row as `__proto__`.** A table name, a column's property name, a table or output alias and a relation's name of `__proto__` are each refused before any row is built ([Declaring tables](../schema/declaring-tables.md), [Relations](./relations.md)).
- **The ORM's own copies keep such a key a key.** A copy the unit of work takes — a snapshot, a value stored on an object, a `copyOf()` copy — defines its keys rather than assigning them, so a key named `__proto__` that a document holds as its own stays a value in the copy, never its prototype.

---

## Errors and logs name no bound value

- **Voltis adds no bound value to a message, a log line or a log context.** The ORM's errors and its request-end report name tables, classes, columns and counts — never a key, a cell or a snapshot ([Errors](../errors.md)).
- **The caveats are written out on the errors page.** The server's own primary message is carried verbatim in `QueryExecutionError`, and for input-syntax failures the server quotes the offending value in it; the server's DETAIL, which names a duplicate value, stays on the raw driver error, which rides `cause`. A numeric or temporal decode failure quotes the result cell it could not read, and a commit's INSERT hands back its row, so for a column the application set, that cell is the value the commit bound: when the INSERT ran on its own, the failure rides the `cause` of [`CommitIntegrityError`](../errors.md#commitintegrityerror), and in a transaction it propagates as itself ([Errors](../errors.md)).
- **An after-commit callback's failure carries the callback's own message.** Under the default `"log"` mode it is logged with that message; under `"throw"` it rides `AfterCommitHookError`'s `cause`. Keeping it free of values is your code's to do ([Transactions — hooks](../transactions.md#hooks--aftercommit-and-afterrollback)).

---

## No data crosses requests

- **Each request has a unit of work of its own.** Repositories keep nothing about a request, the unit-of-work engine keeps only a record per tracked object, kept against the object in a weak map so it goes when the object does, and each request scope's unit of work is dropped when the scope ends ([Where state lives](./where-state-lives.md)).
- **Every object the ORM hands out inside a request is its request's own.** A row or an entity, and every document, array, `Map` or `Set` read off one, refuses every read and write from another request, from code no request runs and after its request has ended, with [`RequestOwnedObjectError`](../errors.md#requestownedobjecterror), before any value leaves it. A bytes cell is handed out as a copy, and a date as a copy whose setters write through to the object's own date in its request alone ([Where state lives](./where-state-lives.md)).
- **Nothing another request holds becomes part of an object.** A plain object, an array, a `Map`, a `Set`, bytes or a date stored on an object is stored as a copy, and another request's row or entity is refused at the assignment — except a `Map`'s keys and a `Set`'s members, which are kept as they are, unchecked, and a value object, any other class instance, or what a `#private` field holds, which is stored as given ([Where state lives](./where-state-lives.md), [Where state lives — Known limits](./where-state-lives.md#known-limits)).
- **A unit of work holds only its request's objects.** Every repository call that takes an object refuses another request's before any SQL, and staging refuses a plain object and a value read off an object the ORM handed out ([The unit of work — another request's object](./unit-of-work.md#another-requests-object)).
- **Data is handed on as a copy.** `copyOf()` makes a plain copy of a row that belongs to no request, and refuses an entity the ORM hands out, whose data is handed on as a DTO ([Where state lives — Handing data on](./where-state-lives.md#handing-data-on--copyof)).
- **Inspecting an object elsewhere shows no value.** `console.log()` and `util.inspect()` print a placeholder that names the object, and a log call records as that placeholder a row, an entity, or a document, an array, a `Map` or a `Set` read off one, that the calling code may not read, and the call does not throw ([Where state lives](./where-state-lives.md#inspecting-and-logging-an-object)). An `Error` is kept as it is, whatever it holds, so give it no row or entity as its `cause`: the cause is read only when the record is formatted, and where it is refused then, the record is not written ([Logging — A record's context is captured at the call](../../logging/index.md#a-records-context-is-captured-at-the-call)).
- **A singleton cannot capture a request-scoped service through the container.** The container refuses a singleton whose construction resolves one through the dependencies it follows, at boot and at resolution; a capture through a fresh resolution, or a holder it does not know about, is outside the check ([The service container — What the Checks Cannot See](../../core-concepts/service-container.md#what-the-checks-cannot-see)).

The guarantee has stated limits — a function held in an entity's field reads its `#private` fields unchecked, and so does a method reading another entity's; a `#private` field holds and hands out what it is given as it is; a `Map`'s keys and a `Set`'s members are kept as they are, unchecked; class instances the framework does not own are handed out as they are, and an in-process command that outlives its caller's request cannot read its own objects, since detached work with a lifetime of its own is a job, which a worker runs in a scope of its own. They are on [Where state lives — Known limits](./where-state-lives.md#known-limits).

---

## What stays the application's

The framework keeps values out of SQL text and out of its own messages, and keeps requests apart. What follows is the application's to decide:

- **Who may load what.** A repository reads any row its query matches; authorisation, and scoping rows to a tenant, are the application's (tenant scoping in the ORM is *Not yet implemented*).
- **What the input may set.** Validate request input into a schema before it reaches `make()` or an edit, so a row from unvalidated input cannot set a column the user should not ([Table repositories](./table-repositories.md), [Form requests](../../validation/form-requests.md)).
- **What a response exposes.** A row or an entity passed straight to `json()` sends every field it holds; a resource whitelists what leaves ([Resources](../../core-concepts/http/resources.md)).
- **What your own messages carry.** A `duplicateOf()` translation, an exception of your own and an after-commit callback carry whatever your code puts in them, and a log call records the context you give it — a row logged in its request is logged with its values.
- **What a copy is used for.** A `copyOf()` copy or a DTO you put in a cache is shared by every request that reads it, and no longer refuses anyone ([Where state lives — Singletons and caches](./where-state-lives.md#singletons-and-caches)).
- **SQL you write as text.** Raw statements and tagged templates bind their values, and the text you write is sent as written. Which identifiers you splice in is yours to decide: `identifier()` escapes a name, but the name still changes what the statement does ([Tagged templates — Dynamic identifiers](../tagged-templates.md#dynamic-identifiers--identifiername), [Running queries](../running-queries.md)).

---

## Related

- [Where state lives](./where-state-lives.md) — request isolation in full: what is per request, request-owned objects, `copyOf()`, singletons and caches, `runInScope()` and in-process commands.
- [Errors](../errors.md) — the redaction guarantees, and every error the ORM raises, with its code and its message.
- [The unit of work](./unit-of-work.md) — the refusals a commit makes before any SQL, and the checks on the database's answers.
- [Values and types](../values-and-types.md) — the value domain, the lone-surrogate refusal and what each type arrives back as.
- [PrototypeSafeJson](../../utilities/prototype-safe-json.md) — the framework's one guard against JSON prototype pollution.
- [Resources](../../core-concepts/http/resources.md) — whitelisting what a response sends.
