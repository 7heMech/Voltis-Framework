# Where state lives

One Voltis process serves many requests at once, so the ORM keeps what it knows about a request inside that request's scope. Repositories and the unit-of-work engine are process-wide and keep no request's state; each request scope has a unit of work of its own, which is dropped when the scope ends; and every row and entity the ORM hands out inside a request belongs to the request it was loaded or made in, and refuses to be read or written anywhere else, within the limits stated [below](#known-limits).

This page is the database's side of the rule on [Facades and helpers](../../core-concepts/facades-and-helpers.md#shared-is-not-leaked--where-state-lives-decides), *Shared is not leaked — where state lives decides*: app-global state may sit in a singleton's fields, per-request state never does. A row is per-request state. Put one in a singleton or a cache, and the next request that reads it is refused with [`RequestOwnedObjectError`](../errors.md#requestownedobjecterror) before any value leaves it. To hand data on, copy it with `copyOf()` while the request runs:

```typescript
// Illustrative — inside a PostController action, with a PostCache singleton injected
const post = await this.posts.findOrFail(id);

this.cache.put(copyOf(post));   // a plain copy no request owns, never the row itself
```

---

## What is process-wide and what is per request

| State | Where it lives |
|---|---|
| A repository | Anywhere, at any lifetime. It works out what it needs from its table declaration once and holds nothing about a request, so a singleton may hold one; each call works in the calling code's request. |
| The unit-of-work engine | One per process, keeping no request's state. Across requests it holds a single record per tracked object — the scope that owns it, its table and its key as loaded, a snapshot of its values, the parts it owns and whether its row is retired — kept against the object in a weak map, so the record goes when the object does. A commit that deletes the object's row forgets the record sooner. |
| A unit of work | One per request scope, created the first time the scope uses it: its identity map, its staged writes and its waiting after-commit callbacks. Dropped when the scope ends, after the [request-end report](./unit-of-work.md#the-request-end-report). |
| Read/write routing | The sticky read-your-writes flags live in the request's outermost live scope, so a command called in-process shares its caller's ([Read/write splitting](../read-write-splitting.md)). |
| A manual transaction handle or a pooled stream | Registered with the scope that opened it: one still open when that scope ends is rolled back or closed, and named in a warning ([Monitoring](../monitoring.md)). |
| A request-scoped service | The scope's own instance store ([The service container](../../core-concepts/service-container.md)). |
| A row or an entity the ORM hands out | Its request's own: usable in that request alone ([below](#every-object-belongs-to-its-request)). |

The unit of work is not a container service. Nothing injects it and no class names it: the framework binds its engine at boot, and code reaches the request's unit of work through repositories and the commit methods — `commit()`, `transactional()`, `discard()`, `afterCommit()` and `clear()` — on `Service`, `Handler`, `Controller`, `Middleware`, `Command`, `Listener`, `Subscriber` and `Job` ([The application layer](../../core-concepts/application-layer.md)).

---

## Every object belongs to its request

Every object the ORM hands out inside a request belongs to that request: a row or an entity a repository loads, the rows of a relation it loads and the parts of a root, a row from `make()`, a row an upsert hands back, and an entity constructed inside the request. Such an object is usable only by its own request's work. Anywhere else, every read and every write of it — a property, a method, `Object.keys()`, a spread — throws `RequestOwnedObjectError` at the property, before any value leaves the object:

| `reason` | Where the code runs |
|---|---|
| `"other-request"` | In another request's scope, or in work another request runs outside its scope through `RequestScope.runOutside()`. |
| `"outside-request"` | In code no request runs, such as a timer or a listener set at boot. |
| `"request-ended"` | Anywhere, once the object's own request has ended — a timer or a promise that outlived it, or the next request reading what an earlier one cached. |

So a row one request put in a singleton yields nothing to the next. Here a controller caches the row itself; the `put()` compiles, since the row has every field the cache asks for:

```typescript
// Illustrative — inside a PostController action, with a PostCache singleton injected
const post = await this.posts.findOrFail(id);

this.cache.put(post);   // the row itself
```

The next request that reads the cached entry — to send it as JSON, say — is refused, and, unless the application maps the error, answers 500:

```
a row of table 'posts' belongs to a request that has ended: an object the ORM hands out is usable only in its own request, and never after it. Copy what you need while the request runs, or find it again in the request that needs it.
```

Read while the first request still runs, the same entry is refused with `other-request`:

```
a row of table 'posts' belongs to the request it was loaded or made in, and this is another request: an object the ORM hands out is usable only in its own request. Find it again in this request, and keep per-request objects out of singletons and caches.
```

The error names the object's table and, for an entity, its class — never a value. Its code, fields and every message are on [Errors — `RequestOwnedObjectError`](../errors.md#requestownedobjecterror).

What stays plain, usable anywhere:

- **A copy** made with `copyOf()`, a value read off an object (a string, a number), and a DTO built from them.
- **A value object or a datetime primitive** an object holds. The framework treats any class instance it does not own as immutable, and hands it out as it is.
- **An object made outside any request**: a row or an entity read through a repository outside any request scope, which is untracked, an entity built in a domain unit test or in a module's `boot()`, and a row `make()` hands back once its request scope has ended.
- **A row literal you write by hand,** and a row the query builder returns: the builder tracks nothing.

A plain object cannot be staged: the unit of work tracks only its request's objects, so staging one is refused with [`UntrackedRowError`](../errors.md#untrackedrowerror) (`not-request-owned`). A new row comes from `make()`, a stored one from its repository, and an entity is built inside the request that writes it. Nor is a value read off an object the ORM handed out ever a row of its own, owned though it is ([below](#what-an-object-hands-out)).

### What a request is

A request is a scope and the scopes opened inside it:

- **An HTTP request** is one, and so is **a console command run** from the command line, unless the command declares `runsInRequestScope = false`: such a command runs with no scope at all.
- **A command called in-process** with `app().callCommand(...)` runs in a scope of its own inside its caller's request, so the two read each other's objects ([below](#commands-called-in-process)).
- **`container.runInScope()` work** is a request of its own, even when called from inside another request ([below](#out-of-band-work--containerruninscope)).
- **Work a request runs outside its scope** through `RequestScope.runOutside()` — a command that declares `runsInRequestScope = false`, called in-process — is still that request's work: the request's objects answer there. Another request's `runOutside()` work is refused (`other-request`).

### What an object hands out

What is read off an object the ORM handed out is owned by the same request, or is a copy — a `Map`'s keys and a `Set`'s members aside, which come back as they were given ([Known limits](#known-limits)):

| Read off the object | Hands out |
|---|---|
| A plain object or an array — a `jsonb` document, a list cell, a relation's rows, an entity's array | The object's own, owned by the request at any depth: it edits in place in its request, and refuses every other, as its owner does. A spread of the row hands on the same owned value. It is never a row of its own: staging it, `persisted()` of it and `load()` onto it are refused with `UntrackedRowError` (`value-of-another-object`). |
| A `Map` or a `Set` an entity holds | The entity's own collection, owned by the request: every method is checked on every call, so a method or an iterator taken from it is refused elsewhere too. |
| A `Date` | A real `Date`, the same one at every read in the request, whose setters write through to the object's own date there and are refused elsewhere. |
| A bytes cell (`Uint8Array`) | A copy at every read, so bytes change by assignment ([Table repositories](./table-repositories.md)). |
| A value object, a datetime primitive, any other class instance | Itself. |

A new row's documents and arrays are replaced, once the commit that inserts it stands, by the ones its INSERT returned — a document's dates as ISO text — so a document or a date read off the row before then is no longer the row's ([The unit of work — Applying the writes](./unit-of-work.md#applying-the-writes)).

An entity's own methods and accessors check the entity they run on, so a method borrowed from its class's prototype and called on another request's entity is refused as a read through the entity is. The details for the classes you write are on [The domain model](../../core-concepts/domain-model.md).

### What goes in is copied

A value stored on an object the ORM hands out — assigned to it, given to `make()`, set in an entity's constructor — is stored as a copy: plain objects, arrays, `Map`s, `Set`s, bytes and dates, at any depth, a document read off another owned object included. So nothing the caller keeps, and nothing another request holds, is part of the object:

```typescript
// Illustrative — inside an action, with a UserRepository over the users table from Declaring tables
const DEFAULT_SETTINGS = { theme: 'light', newsletter: false } as const;

const user = await this.users.findOrFail(7);

user.settings = DEFAULT_SETTINGS;    // stored as a copy
user.settings.newsletter = true;     // edits the row's own document
DEFAULT_SETTINGS.newsletter;         // → false: the shared default is untouched
```

The other direction holds too: an edit made to the assigned value afterwards does not reach the row. Edit through the object, not through the value you assigned. A `Map`'s keys and a `Set`'s members are kept as they are, unchecked, since a collection finds them by identity. A row or an entity the ORM hands out, held as the value or inside a plain object, an array or a `Map`'s values, keeps its identity — a relation's row, a part given to a root — once the ownership check has let it in: another request's row or entity there, or a document or an array read off one, is refused at the assignment, before anything is stored.

### Every call that takes an object checks it

A unit of work holds only its own request's objects. Every repository call that takes an object checks it first, tracked or not — `stage()`, `remove()`, `hardDelete()`, `restore()`, `unstage()`, `versionOf()`, `expectVersion()`, `load()` and `persisted()` — and so does the commit's planning of every root and part. Another request's object is refused there with its own `RequestOwnedObjectError`, before any SQL, and never enters this request's unit of work. `load()` is among them because loading a relation onto a cached row would attach one request's rows to another's object.

[`CrossRequestEntityError`](../errors.md#crossrequestentityerror) is the refusal within one request: an object another unit of work of the same request tracks — a command called in-process and its caller — since each stages only its own. [The unit of work — another request's object](./unit-of-work.md#another-requests-object) lists the calls.

---

## Handing data on — `copyOf()`

`copyOf(value)`, from `voltis/database`, copies a row, or anything read off one, into plain data no request owns: documents, arrays, loaded relation rows and bytes at every depth, with a cycle through loaded relations kept as a cycle and any other instance, such as a temporal value, kept as it is. It hands back the type it is given. The copy reads anywhere and at any time, and can be frozen. A `Map`'s keys and a `Set`'s members are kept as they are, though, not copied: a copy of a `Map` keyed by, or a `Set` holding, entities or documents the request owns still holds them, and they refuse elsewhere. Keep a collection's keys and members to primitives and immutable values when it is to be copied out. `structuredClone()` takes it without throwing, but turns the temporal values and value objects it holds into plain objects that have lost their class:

```typescript
// Illustrative — inside a PostController action, with a PostCache singleton injected
const post = await this.posts.findOrFail(id);

this.cache.put(copyOf(post));
```

Or keep only the values the cache needs, which are plain already:

```typescript
// Illustrative — the same action, caching values
this.cache.put({ id: post.id, title: post.title, slug: post.slug });
```

- **Make the copy in the row's own request.** `copyOf()` reads through the row, so when it runs in another request, in code no request runs or after the row's request has ended, the row, and any value read off it, is refused with its own `RequestOwnedObjectError`.
- **A copy is not tracked.** Staging it is refused with `UntrackedRowError` (`not-request-owned`). To change the row, find it again in the request that changes it.
- **An entity the ORM hands out is refused** with [`UncopyableEntityError`](../errors.md#uncopyableentityerror), wherever `copyOf()` runs, unless it is a `Map`'s key or a `Set`'s member, which the copy keeps as it is: a copy of its fields would carry none of its rules. Hand an entity's data on as a DTO built from what it exposes, as a read model's DTOs are ([Aggregate repositories](./aggregate-repositories.md)). An entity built or loaded outside any request scope — in a unit test, at boot, in a command declaring `runsInRequestScope = false` — or built after its request scope has ended, is a plain object, and `copyOf()` hands it back as itself, not as a copy.
- **A spread is shallow.** `{ ...post }` is a plain object, but the documents and relation rows it holds are still the request's own, and refuse elsewhere.
- **`structuredClone()` throws** on an object the ORM hands out, and on a document or an array read off one, in its own request too.
- **A JSON round trip changes what it copies:** bytes and temporal values come back as something else. Use `copyOf()`.

---

## Singletons and caches

A singleton is shared by every request in the process, so its fields hold only app-global state. The `PostCache` this page's examples use is one, bound with `container.singleton(PostCache, PostCache)` in the Blog module's `register()` ([below](#out-of-band-work--containerruninscope)):

```typescript
// modules/Blog/Application/Services/PostCache.ts
import { Service } from '@shared/Application/Services/Service';

export type CachedPost = {
    readonly id: number;
    readonly title: string;
    readonly slug: string;
};

// One per process, bound as a singleton: every request reads the same map.
export class PostCache extends Service
{
    private readonly postsById: Map<number, CachedPost> = new Map();

    public get(id: number): CachedPost | null
    {
        return this.postsById.get(id) ?? null;
    }

    public put(post: CachedPost): void
    {
        this.postsById.set(post.id, post);
    }
}
```

What its fields, and any singleton's, may hold:

- **Hold:** repositories, configuration, clients, and copies or values keyed by id.
- **Never hold:** a row, an entity, or a document, an array, a `Map` or a `Set` read off one. Each refuses the next request.

A request-scoped service may hold the request's rows and entities: it lives in the request's own scope and ends with it. The container refuses a singleton whose construction resolves a request-scoped service through the dependencies it follows, at boot and when it is resolved ([The service container — Singletons and Request-Scoped Services](../../core-concepts/service-container.md#singletons-and-request-scoped-services)). A capture through a fresh resolution, or through a long-lived holder the container does not know about, is not refused: those limits are on [What the Checks Cannot See](../../core-concepts/service-container.md#what-the-checks-cannot-see).

A copy in a cache is shared too: every request that reads the cache reads the same plain object, and any of them can change it. `Object.freeze(copyOf(post))` stops edits to the top level; freeze the nested values as well when nothing should change them.

---

## Inspecting and logging an object

`console.log()`, `Bun.inspect()` and `util.inspect()` show an object the ORM hands out in full in its own request. Anywhere else they show only a placeholder that names it, never a value:

```
[a row of table 'posts', which belongs to another request]
[a row of table 'posts', which belongs to a request this code runs outside]
[a row of table 'posts', whose request has ended]
```

A tracked entity reads `[an entity of class 'Order' (table 'orders'), …]`. An object no unit of work tracks yet is named without its table: `[an entity of class 'Order', …]` for an entity built in the request, and `[an object, …]` for a row from `make()` before its commit, or a document read off a row. With custom inspection turned off, an inspector finds no values at all: they are kept off the object it reads.

A log call captures its context at the call. An object of the calling code's request is copied there and then, so the record holds its values as they were, whenever the record is written — a `Date`, a `Map`'s keys and a `Set`'s members aside, which are kept by reference ([Logging — A record's context is captured at the call](../../logging/index.md#a-records-context-is-captured-at-the-call)); a row, an entity, or a document, an array, a `Map` or a `Set` read off one, that the calling code may not read is recorded as the placeholder above (what is read off one as `[an object, …]`), and the log call does not throw. An `Error` is kept as it is, whatever it holds, so give it no row or entity as its `cause`: the cause is read only when the record is formatted, and where it is refused then, the record is not written ([Logging — A record's context is captured at the call](../../logging/index.md#a-records-context-is-captured-at-the-call)). What a log line records is still your choice: logging a row writes its values to the log ([Logging](../../logging/index.md)).

`instanceof` works from anywhere, and so does returning an object from an `async` function: promise resolution reads its `then`, which answers `undefined` wherever the object may not be read, so nothing of the object is handed out.

---

## Freezing

An object the ORM hands out cannot be frozen, sealed or made non-extensible, since a commit writes its key, its version and its times when it applies. In its own request, `Object.freeze(post)`, `Object.seal(post)` and `Object.preventExtensions(post)` throw a `TypeError` — the language's own refusal, not a member of the `DatabaseError` family:

```
An object the ORM hands out cannot be frozen, sealed or made non-extensible: the unit of work writes its key, its version and its times when a commit applies. Freeze a copy instead: Object.freeze({ ...object }).
```

Anywhere else the ownership check comes first, and the refusal is `RequestOwnedObjectError`. Freeze a copy: `Object.freeze({ ...post })`, as the message suggests, freezes a shallow copy whose documents are still the request's own, and `Object.freeze(copyOf(post))` freezes a copy that holds nothing of the request.

An entity that freezes itself in its constructor passes a unit test, where it is a plain object, and fails in a request. Keep an entity's fields `readonly` instead.

---

## Out-of-band work — `container.runInScope()`

Work that runs outside any request — a script, a scheduled task, a warm-up at boot — has no unit of work: outside a scope, a repository read is untracked and the staging verbs are refused ([The unit of work — outside a request](./unit-of-work.md#outside-a-request-and-after-one)). `container.runInScope(work)` runs the work in a request scope of its own, where repositories, the unit of work and request-scoped services behave as they do in a request. Here the Blog module warms its `PostCache` when the app boots, reading the newest posts through its `PostRepository`:

```typescript
// modules/Blog/BlogModule.ts
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';

import { PostCache } from '@modules/Blog/Application/Services/PostCache';
import { PostRepository } from '@modules/Blog/Infrastructure/Persistence/PostRepository';
import { registerBlogRoutes } from '@modules/Blog/Interface/Routes/blog.routes';

export class BlogModule extends Module
{
    public register(container: ServiceContainer): void
    {
        // One cache for the process: every request reads the same instance.
        container.singleton(PostCache, PostCache);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerBlogRoutes(router);

        const cache = await container.resolve(PostCache);

        // Out-of-band work: boot() runs in no request, so it opens a scope of its own.
        await container.runInScope(async (store) =>
        {
            const posts = await container.resolve(PostRepository, store);

            for (const post of await posts.query().latest().limit(20).get())
            {
                // Values, not the row: the row is this scope's own, and refuses every later request.
                cache.put({ id: post.id, title: post.title, slug: post.slug });
            }
        });
    }
}
```

- **`work` receives the scope's store.** Resolve services through it, so a request-scoped dependency has one instance for the whole scope. Code that reads the scope itself — repositories, the unit of work, request-scoped facades — needs nothing passed.
- **The scope ends when `work` settles.** It ends `completed` when `work` returns, and the request-end report runs as at the end of a request; it ends `failed` with reason `threw` when `work` throws, the report stays silent, and the error propagates unchanged. `runInScope()` resolves to what `work` returns. How a scope's end is handed to the code listening for it is on [The request lifecycle](../../architecture/request-lifecycle.md).
- **Return values, not objects.** The objects `work` reads belong to its scope, which has ended by the time `runInScope()` returns: one returned or kept is refused with `request-ended`. Return what you need as values, a `copyOf()` copy or a DTO.
- **Boot work runs in every process that boots the app** — the server, and every command that boots it — so a warm-up like this one reads and never writes, and a read that fails fails the boot.

### Called from inside a request

`runInScope()` always opens a request of its own, even when an HTTP request or a command calls it. Its work has its own unit of work, and the two requests cannot use each other's objects: the caller's objects are refused inside the work (`other-request`), and the work's objects are refused in the caller, while the work runs and after:

```typescript
// Illustrative — inside a PostController action
const container = app().container;

const title = await container.runInScope(async (store) =>
{
    const posts = await container.resolve(PostRepository, store);
    const post = await posts.findOrFail(id);   // another object than any the action holds for the row

    return post.title;   // a value: the row itself is refused once the work settles
});
```

A database transaction is another matter. A transaction is carried by the async context, not by the scope, so work started inside `transactional()` or `db().transaction()` runs in that transaction, and its `commit()` writes into it when it is a read-write transaction and the writes are for its connection. A commit for another connection inside it is refused with [`CommitSpansConnectionsError`](../errors.md#commitspansconnectionserror) (`ambient-transaction`), and one with writes inside a read-only transaction on their connection with [`CommitInReadOnlyTransactionError`](../errors.md#commitinreadonlytransactionerror), both before any SQL. The after-commit callbacks a commit there takes then run at that transaction's COMMIT, after the work's scope has ended, so a callback reads values it copied while the work ran, never the work's objects. A `runInScope()` call the transaction's work did not await, still running once the transaction has begun to settle, can no longer change its unit of work through the transaction: a staging, an `afterCommit()` or a commit there, or the tracking of a repository read's rows, is refused with `TransactionSettledError` ([The unit of work — Work a settled transaction left running](./unit-of-work.md#work-a-settled-transaction-left-running)).

### Opening a scope by hand

`RequestScope.run(frame, callback)`, from `voltis/container`, is the low-level primitive the kernels open their scopes with. It disposes nothing itself: the unit of work's request-end report, and the sweep of a leaked manual transaction or stream, run only if the code that opened the scope disposes its store. Out-of-band work uses `runInScope()`, which does both ([Facades and helpers — Out-of-band work](../../core-concepts/facades-and-helpers.md#out-of-band-work-containerruninscope); the frame itself is on [The frame API](../../core-concepts/facades-and-helpers.md#the-frame-api)).

---

## Commands called in-process

A command called in-process with `app().callCommand(...)` runs in a scope of its own, opened inside its caller's, and belongs to its caller's request:

| The command's own | Shared with its caller |
|---|---|
| Its instance store, so its request-scoped services are its own | Every object the ORM hands out, both ways: the command reads its caller's objects, and the caller reads the command's, after the command has returned too, until the request ends |
| Its unit of work: it stages and commits only what it tracks | The sticky read-your-writes flags |
| Its scope's end, with its own outcome and its own request-end report, when it returns | The refusal of a commit while a manual transaction is open on its connection, in the committing scope or a scope it was called from: a handle its caller holds open refuses the command's commit ([`ManualTransactionOpenError`](../errors.md#manualtransactionopenerror)) |
| A manual transaction handle or pooled stream it leaves open, rolled back or closed when its own scope ends | An ambient transaction: called inside a read-write one, the command's commit writes into it when the writes are for its connection, and inside a read-only one a commit with writes is refused before any SQL, as [above](#called-from-inside-a-request) |

Staging stays per unit of work. The command may read its caller's objects, but staging one the caller's unit of work tracks — an object it loaded, or one a commit of its stored — or removing, restoring, unstaging, versioning or loading relations onto it, is refused with [`CrossRequestEntityError`](../errors.md#crossrequestentityerror), and so is the caller doing the same with the command's:

```
The unit of work cannot use a row of table 'posts' that another unit of work tracks — a command's called in-process, or its caller's, since a command has a unit of work of its own: each stages only the objects it tracks. Stage it through the unit of work that loaded it, or find it again through this one's repositories.
```

Stage an object through the unit of work that loaded it, or find it again through the other's repositories. Each holds its own object for a row both read, since each has an identity map of its own. A new object either one made can be staged by both: whichever commits first stores it, and the other's whole commit is then refused, so stage a new object in one of them only ([The unit of work](./unit-of-work.md)).

Because the command belongs to its caller's request:

- **Its after-commit callbacks read its objects** at its caller's COMMIT, when its commit ran inside its caller's transaction, though its own scope has ended by then.
- **Its commit's events wait for that COMMIT too,** and are delivered in its caller's frame ([Events — Where deliveries run](../../events/where-deliveries-run.md#the-scope-a-listener-runs-in)).
- **A rollback of its caller's transaction undoes what its commit applied** — a new row's key, say — even when the command has returned, so the caller never holds a key the database does not.

A command that declares `runsInRequestScope = false` runs with no scope at all, even when called in-process. It has no unit of work: its staging verbs are refused with [`UnitOfWorkUnavailableError`](../errors.md#unitofworkunavailableerror) (`no-scope`), and its `commit()` writes nothing, handing on only the events declared on it. It is work its caller's request runs outside its scope, so it still reads its caller's objects. A throw from it meets the console's default rendering alone ([Console exception handling](../../console/exception-handling.md)).

**Await an in-process command.** A command that outlives its caller's request — a call nothing awaited — belongs to a request that has ended: its own objects refuse it, and its repositories' finders are refused with `RequestOwnedObjectError` (`request-ended`) as they read their first row, though its own scope is live. Detached work that outlives a request, run with a scope and a lifetime of its own, is a job: queue it with `this.queue()`, and on a database connection a worker runs it in a request scope of its own ([Where jobs run](../../queue/where-jobs-run.md)). Otherwise await the command, or run the work through `runInScope()`.

---

## Memory

- **A request holds every object it loads until its scope ends.** The identity map keeps one object per row, so a request that reads many rows — a long command, an import — holds them all. `clear()` lets the identity map go between batches, `chunk()` lets go of each batch before it reads the next ([Working at scale — What a walk releases](./working-at-scale.md#what-a-walk-releases)), and a transaction's rollback lets go of the objects first loaded through it, so a retried attempt reads them afresh ([The unit of work — A transaction owns its work](./unit-of-work.md#a-transaction-owns-its-work)). Past `database.orm.trackedObjectWarningThreshold` tracked objects in one scope — 10,000 unless set, `null` to turn it off — that scope logs one warning.
- **Nothing process-wide grows with requests.** The engine's record of an object is kept against the object in a weak map, so it goes when the object does, and the unit of work's own state is dropped when its scope ends.
- **An object kept past its request still holds its values in memory,** though nothing can read them. A cache of such objects is dead weight as well as a refusal waiting to happen: hold copies or values.

---

## Known limits

- **A function held in an entity's field reads its `#private` fields unchecked.** An arrow function closes over its entity, so one read off the entity while its request ran, and called later from another request, reads a JavaScript `#private` field with no check. Nor is a method checked that was taken from the class's prototype before any entity of the class was made, or one defined as non-configurable. Keep an entity's fields TypeScript-`private`: every read of one goes through the entity, and is checked.
- **A method reads another entity's `#private` fields unchecked.** A method that reads `other.#id` of an entity passed to it — an `equals()`-style comparison, say — or a static method that reads `entity.#secret` reads another request's entity with no check, since only the entity a method runs on is checked ([The domain model — Private fields](../../core-concepts/domain-model.md#private-fields)).
- **A `#private` field takes what it is given as it is.** A value stored in one is not copied in, and one a method returns from it is handed out unowned. The check on another request's part held there comes at the commit's planning, which refuses it before any SQL.
- **A `Map`'s keys and a `Set`'s members are kept as they are.** A collection finds them by identity, so they are neither copied nor checked on the way in, and come back as they were given: a plain object held as one is handed out as the caller's own, unowned, and another request's row or entity added as one is not refused. `copyOf()` keeps them as they are too.
- **Class instances the framework does not own are shared.** A value object, a datetime primitive or any other class instance an object holds is handed out and stored as it is, taken as immutable. Keep value objects immutable, and keep a collection's keys and members to primitives, entities and immutable values.
- **In-process work that outlives its caller** cannot read its own objects. Detached work with a lifetime of its own is a job, which a worker runs in a request scope of its own. Await what a request starts: a refusal in work nothing awaits reaches no exception handler, and is logged as an unhandled rejection, or, thrown straight from a timer's callback, as an uncaught exception, which ends the process ([Uncaught failures](../../system/uncaught-failures.md)).

---

## What to watch

- **Nothing in the types stops a row reaching a cache.** A row has every field a cached shape asks for, so `this.cache.put(post)` compiles, and the next request is refused. Put `copyOf(post)` or the values there.
- **A spread is not a copy.** `{ ...post }` hands on the same documents and relation rows, which still refuse elsewhere. Use `copyOf()`.
- **A callback that runs after its scope reads no object of it.** An after-commit callback queued in `runInScope()` work that runs inside a transaction runs at that transaction's COMMIT, after the work has ended. Copy what the callback needs first:

  ```typescript
  // Illustrative — a handler's handle(), run in runInScope() work inside a transaction
  const title = post.title;

  this.afterCommit(() =>
  {
      log().info('Post published', { title });
  });
  ```

- **An entity built or loaded outside a request cannot be written in one.** One built or loaded at boot, or built in a unit test, is a plain object, and staging it is refused (`not-request-owned`). Build the entities a request writes inside it, or find them again there.
- **`Object.freeze()` on a row throws.** Freeze a copy.

---

## Related

- [Safety](./safety.md) — the ORM's guarantees in one place, request isolation among them.
- [The unit of work](./unit-of-work.md) — its lifetime per scope, outside a request and after one, and the calls that refuse another request's object.
- [Errors — `RequestOwnedObjectError`](../errors.md#requestownedobjecterror) — the reference entry, with every reason, its fields and its messages.
- [The domain model](../../core-concepts/domain-model.md) — what an entity stores and hands out inside a request, private fields, and freezing.
- [Facades and helpers](../../core-concepts/facades-and-helpers.md) — *Shared is not leaked*, the rule this page applies to the database, and the request-scope API.
- [Table repositories](./table-repositories.md) — rows as a repository hands them out, cell by cell, with `copyOf()` for a cache.
- [Console commands](../../console/commands.md) — calling a command from application code, and `runsInRequestScope`.
- [Events — Where deliveries run](../../events/where-deliveries-run.md) — the scope a listener gets, and why an event carries plain values.
- [Where jobs run](../../queue/where-jobs-run.md) — the request scope each attempt at a job gets, and why a job carries ids rather than rows.
- [Uncaught failures](../../system/uncaught-failures.md) — what happens to a refusal in work that outlived its request, which no handler sees.
