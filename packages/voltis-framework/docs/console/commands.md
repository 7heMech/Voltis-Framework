# Writing commands

A command is a class extending the `Command` base (through your app's `ConsoleCommand` extension point), declaring its CLI surface as statics and implementing `handle()`.

## Anatomy

```ts
import { Input } from 'voltis/console';
import { defineSignature } from 'voltis/console';
import { ConsoleCommand } from '@shared/Interface/Commands/ConsoleCommand';
import { CalendarEventConflictChecker } from '@modules/Calendar/Domain/Services/CalendarEventConflictChecker';

export class SyncCalendarCommand extends ConsoleCommand
{
    public static readonly signature = defineSignature('calendar:sync')
        .argument('provider', { default: 'google', description: 'The calendar provider to sync from' })
        .flag('dry-run', { description: 'Resolve conflicts without writing events' });

    public static readonly description = 'Synchronise calendar events from an external provider.';

    // Constructor dependencies resolve through the container, exactly
    // like a controller's.
    public constructor(private readonly conflictChecker: CalendarEventConflictChecker)
    {
        super();
    }

    public async handle(input: Input<typeof SyncCalendarCommand.signature>): Promise<number>
    {
        this.io.info(`Syncing calendar events from '${input.argument('provider')}'...`);

        if (input.option('dry-run'))
        {
            this.io.comment('Dry run — no events will be written.');
        }

        return this.succeed(`Calendar sync for '${input.argument('provider')}' complete.`);
    }
}
```

## Command namespaces

Command names group into namespaces with a colon: `calendar:sync`, `calendar:sort`, `key:generate`. The convention is `<area>:<action>` — the area is usually the module that owns the command — and deeper nesting is allowed (`calendar:events:prune`). Namespacing is more than a naming style; the console understands it:

- **`voltis list` groups by namespace** — commands without a namespace render first, then each namespace as its own block, so related commands read together.
- **Typing just the namespace suggests its commands** — `voltis calendar` is not a command, so the CLI answers with every `calendar:*` command as a did-you-mean suggestion.
- **Generators derive the namespace for you** — `voltis create:command SyncOrders --module=Billing` stubs `defineSignature('billing:sync-orders')`; a command generated into `shared/` gets no namespace.

Segments are lowercase kebab-case joined by colons — the full character rules live in [Signatures — naming rules](./signatures.md#naming-rules).

Every command name must be unique, and the names of the framework's own commands are taken: `serve`, `dev`, `list`, `build`, `compile`, `schema:validate`, `db:migrate`, the `key:*`, `server:*` and `create:*` commands, the queue's commands (`queue:work`, `queue:start`, `queue:stats` and the rest, listed on [Jobs and Queues](../queue/index.md)), the session's (`session:install-table`, `session:prune` and `session:revoke`), the mail history's (`mail:install-table` and `mail:prune`) and auth's (`auth:install-tables` and `auth:prune`). A command of the app's that declares one of them is refused with `DuplicateCommandNameError` whenever the console reads the app's commands: `voltis list`, `--help`, and every run of a command on the booted app fail until it is renamed. Names are taken one by one, not by namespace, so a `queue:purge` of the app's own is allowed. `voltis list` shows every name in use.

## Where commands live — auto-discovery

Commands are discovered from two conventional locations:

- `modules/<Module>/Interface/Commands/`
- `shared/Interface/Commands/`

Drop a class there with a `static signature = defineSignature(...)` and it exists — `voltis list` shows it, `--help` renders it, and it dispatches by name. There is no registration step. Discovery reads the static signature from the source AST into a cached manifest (`storage/framework/cache/command-manifest.json`), which is why listing and help never need to load or instantiate your classes.

Two consequences of the static scan:

- **The class must be exported.** A non-exported class is invisible to discovery (and to production bundling).
- **Signature declarations must be literal.** Names, descriptions, defaults, and shortcuts are read from the source text without executing it, so a computed value (a variable, an interpolated template, a spread) fails the manifest compile loudly, naming the file and class. See [Signatures](./signatures.md#literal-declarations-only).

Commands outside the scanned paths (for example, shipped by a package) register explicitly on the userland `ConsoleKernel` — see [Configuration](./configuration.md#the-userland-consolekernel).

## Dependency injection

Both ends of a command inject:

- **The constructor** resolves through the container — declare your services as parameters, exactly like a controller.
- **`handle()` parameters** resolve by declared type, in a command that runs in its [request scope](../core-concepts/facades-and-helpers.md#the-request-scope) (the default): `Input`, `CommandContext`, and `ConsoleIo` are framework-provided, and anything else resolves from the container. A command that opts out of the scope is the exception ([Commands that run outside a request scope](#commands-that-run-outside-a-request-scope)).

```ts
public async handle(
    input: Input<typeof SyncCalendarCommand.signature>,
    context: CommandContext,
    io: ConsoleIo,
    checker: CalendarEventConflictChecker
): Promise<number>
```

In such a command every parameter is optional — declare only what the command needs, in any order. `this.io` and `this.context` are always available as instance fields regardless.

## Exit codes

`handle()` may return a number, return nothing, or throw:

| Outcome | Exit code |
| --- | --- |
| `return 0` / `return Command.SUCCESS` / return nothing | `0` |
| `return Command.FAILURE` (or any integer 0–255) | that number |
| Parse or validation failure | `2` (`Command.INVALID`) |
| Uncaught error | decided by the [exception chain](./exception-handling.md) — `1` by default |
| Prompt cancelled with Ctrl+C | `130` |

Exit codes are one POSIX byte: `handle()` must return an integer from 0 to 255, or nothing. Anything else — `256`, a negative, a fraction, `NaN` — is rejected loud rather than silently truncated by `process.exit` (256 would wrap to 0 and report success). The same rule applies to the exit code passed to `this.fail(...)`.

Two helpers cover the common endings:

```ts
return this.succeed('Import complete.');      // prints a success line, returns 0

this.fail('Provider rejected the batch.');     // throws CommandFailedError → exit 1
this.fail('Nothing to do.', 3);                // custom exit code
```

`fail()` renders as a plain error line without a stack trace — a deliberate failure is an outcome, not a crash.

## Committing what a command staged

A command carries the commit methods — `commit()`, `transactional()`, `discard()`, `afterCommit()` and `clear()` — as protected members, as every base that runs application work does. One invocation is the console channel's request: it runs in a request scope of its own, with a unit of work of its own, so `await this.commit()` in `handle()` writes everything the invocation staged, whichever repository, service or handler staged it.

A command that changes one post, through the Blog module's `PostRepository` from [Table repositories](../database/orm/table-repositories.md):

```ts
// modules/Blog/Interface/Commands/RetitlePostCommand.ts
import { CommandValidation, defineSignature } from 'voltis/console';
import type { Input } from 'voltis/console';
import { v } from 'voltis/validation';
import { ConsoleCommand } from '@shared/Interface/Commands/ConsoleCommand';
import { PostRepository } from '@modules/Blog/Infrastructure/Persistence/PostRepository';

export class RetitlePostValidation extends CommandValidation
{
    public override schema()
    {
        return v.schema({
            id:    v.number().required().integer().positive(),
            title: v.string().required().max(200),
        });
    }
}

export class RetitlePostCommand extends ConsoleCommand
{
    public static readonly signature = defineSignature('blog:retitle-post')
        .argument('id', { description: 'The post to retitle' })
        .argument('title', { description: 'Its new title' });

    public static readonly description = 'Give a post a new title.';

    public static override readonly validation = RetitlePostValidation;

    public constructor(private readonly posts: PostRepository)
    {
        super();
    }

    public async handle(input: Input<typeof RetitlePostCommand.signature>): Promise<number>
    {
        const data = await input.validate(RetitlePostValidation);
        const post = await this.posts.findOrFail(data.id);

        post.title = data.title;

        this.posts.stage(post);
        await this.commit();   // one UPDATE, when the title changed

        return this.succeed(`Post ${post.id} retitled.`);
    }
}
```

```bash
bun voltis blog:retitle-post 42 'Writing commands'
```

How the scope ends decides what the unit of work reports:

- **Any exit code `handle()` returns ends the scope completed.** Returning `0`, a non-zero code or nothing, the invocation completed, so the request-end report runs: writes staged and never committed, and callbacks no commit took, are logged as warnings on the `Database` channel, as are objects changed but never staged, outside production by default ([The unit of work — the request-end report](../database/orm/unit-of-work.md#the-request-end-report)).
- **A throw ends it failed.** An uncaught error — `this.fail()` included, and whether the command's own exception handler renders it or the chain does — ends the scope failed, and the report stays silent: what the failed run staged was abandoned with it. A failed declared validation (exit `2`) is a throw too, and so is a failure constructing the command.
- **Work that outlives `handle()` is refused,** and nothing awaits its refusal, so no exception handler sees it ([Uncaught failures](../system/uncaught-failures.md)). A promise left running when `handle()` returns, or a timer set inside it, that later calls a commit method is refused with [`UnitOfWorkUnavailableError`](../database/errors.md#unitofworkunavailableerror) (`scope-ended`). Work a transaction inside `handle()` started and did not await is refused sooner, once that transaction has begun to settle: a staging, `unstage()`, `discard()`, `afterCommit()` or `commit()` it makes for the transaction throws [`TransactionSettledError`](../database/errors.md#transactionsettlederror) ([The unit of work — Work a settled transaction left running](../database/orm/unit-of-work.md#work-a-settled-transaction-left-running)). Await the work before the command, or the transaction's work, returns.

Each commit method, inside a scope and outside one, is taught on [The application layer](../core-concepts/application-layer.md); how a commit plans and writes is on [The unit of work](../database/orm/unit-of-work.md).

## Dispatching events

A command carries `dispatch()` too: `await this.dispatch(new ImportFinishedEvent(importId))` delivers the event to its listeners and resolves once every one has run, in the invocation's request scope when it has one. `await this.commit({ events: [...] })` announces it once the commit's writes stand instead. A listener's failure on a dispatch reaches the [console's exception chain](./exception-handling.md), as if the command had thrown it. See [Events](../events/index.md).

## Optional statics

Beyond `signature` and `description`, a command may declare:

| Static | Purpose |
| --- | --- |
| `promptForMissingInput = true` | Opt in to [auto-prompting](./prompts.md#auto-prompting-for-missing-arguments) for missing required arguments. |
| `promptText = { user: 'Which user id?' }` | Per-argument question text for auto-prompt. |
| `validation = SendEmailsValidation` | A [`CommandValidation`](./input-and-validation.md#commandvalidation) class run before `handle()`. |
| `exceptionHandler = RetryAdviceHandler` | A per-command [exception handler](./exception-handling.md#per-command-handlers). |
| `runsInRequestScope = false` | Opt out of the per-invocation [request scope](../core-concepts/facades-and-helpers.md#the-request-scope). On by default — one invocation is the console channel's "request". Declare `false` only for long-running hosts whose `handle()` deliberately never settles (the framework's `serve` does): a scope around a never-returning handler would stay active for the whole process. See [Commands that run outside a request scope](#commands-that-run-outside-a-request-scope). |

### Commands that run outside a request scope

A command declaring `runsInRequestScope = false` runs with no request scope at all — from the command line, and also when an HTTP handler or another command calls it in-process, where it leaves its caller's scope for the length of the call:

- **Request-scoped reads fail loud.** A request-scoped facade read throws `NoActiveRequestScopeError`, and a request-scoped dependency it resolves is built afresh each time.
- **It has no unit of work.** Staging and `afterCommit()` are refused with [`UnitOfWorkUnavailableError`](../database/errors.md#unitofworkunavailableerror) (`no-scope`), while `commit()`, `discard()` and `clear()` do nothing — a `commit()` only hands on the events declared on it, at once or, inside a transaction, after its COMMIT — so nothing it stages can land in its caller's unit of work. `transactional()` still runs its work in a transaction, though staging inside it is refused. A transaction it is called inside still holds for its queries.
- **`handle()` gets no injected parameters.** It is called with `(input, context)`, in that order, whatever its parameters declare, so declare those two or none, reach `this.io` and `this.context` as fields, and take services through the constructor, which still resolves through the container.
- **Its throw meets only the default handler.** Its own exception handler and the app-wide console mappings are skipped — see [Exception handling](./exception-handling.md#the-chain).

## Trapping signals

Long-running commands (workers, watchers) can trap OS signals for the duration of the invocation:

```ts
public async handle(): Promise<void>
{
    this.trap(['SIGINT', 'SIGTERM'], (signal) => {
        this.io.warn(`Received ${signal} — finishing the current job before exiting.`);
        this.stopAcceptingWork();
    });

    await this.runWorkLoop();
}
```

Trappable signals: `SIGINT`, `SIGTERM`, `SIGHUP`, `SIGQUIT`, `SIGUSR1`, `SIGUSR2`. Every trapped listener is removed automatically once `handle()` settles, so traps never leak into later invocations in the same process.

A trap hears signals only. A command that should also stop gracefully after a failure no handler caught, and end with exit `1`, takes the application's termination requests instead ([Uncaught failures — A long-running command of your own](../system/uncaught-failures.md#a-long-running-command-of-your-own)).

## The invocation state map

Every invocation's `CommandContext` carries a string-keyed state map — the console twin of the [HTTP `Context` state map](../core-concepts/http/context.md#the-state-map), with the identical surface. It is the sanctioned channel for carrying computed data **forward** through one invocation: the command records something once, and anything later in the same invocation — a helper the command calls, or an [exception handler](./exception-handling.md) interpreting its failure — reads it back. One `CommandContext` is created per dispatch, so the map lives and dies with the invocation; nothing leaks into the next run.

```ts
export class SyncCalendarCommand extends Command
{
    public static readonly signature = defineSignature('calendar:sync');

    public async handle(): Promise<void>
    {
        this.context.set('sync.startedAt', Date.now());

        let importedCount = 0;

        for (const event of await this.fetchRemoteEvents())
        {
            await this.importEvent(event);
            importedCount += 1;
            this.context.set('sync.importedCount', importedCount);
        }

        this.io.success(`Imported ${importedCount} events.`);
    }
}
```

The full surface:

| Method | Returns | Behaviour |
| --- | --- | --- |
| `context.set<StateType>(key, value)` | `void` | Writes `value` under `key`. The `StateType` generic types the value you store. |
| `context.get<StateType>(key)` | `StateType \| undefined` | Reads the value back, cast to `StateType`; `undefined` when the key is absent. |
| `context.has(key)` | `boolean` | Whether the key is present. |
| `context.delete(key)` | `boolean` | Removes the entry; `true` if the key existed (`Map.delete` semantics). |
| `context.state` | `Map<string, unknown>` | The raw underlying `Map`, for direct iteration or inspection. |

As on HTTP, `get<StateType>` casts the stored value to the generic you pass — the map holds `unknown`, so pairing a typed `set` with a matching `get` is the contract that keeps writer and reader honest.

Exception handlers receive the **same** context, which is what makes the map useful on the failure path — a handler can render how far the command got:

```ts
export class SyncFailureHandler extends ConsoleExceptionHandler
{
    public override report(error: unknown, context: CommandContext): ExceptionReport
    {
        return ExceptionReport.error('Calendar sync failed mid-import.', {
            importedCount: context.get<number>('sync.importedCount') ?? 0,
        });
    }

    public override async render(error: unknown, context: CommandContext): Promise<number | null>
    {
        const importedCount = context.get<number>('sync.importedCount') ?? 0;

        context.io.error(`Sync failed after importing ${importedCount} events — the run is resumable.`);

        return 1;
    }
}
```

The map also rides the invocation's [request scope](../core-concepts/facades-and-helpers.md#the-request-scope): the frame's `channelContext` IS this `CommandContext`, so a hybrid service consulting the ambient scope can read invocation state without the context being threaded to it. For per-invocation *services*, prefer request-scoped registrations (resolved through the container, memoised in the invocation's store) — the state map is for small computed values, not a service registry.

## Calling commands from application code

A route handler, a service or another command can invoke a command programmatically on the booted app:

```ts
import { app } from 'voltis/system';
import { SyncCalendarCommand } from '@modules/Calendar/Interface/Commands/SyncCalendarCommand';

const { exitCode } = await app().callCommand(SyncCalendarCommand, ['google', '--dry-run']);
```

Prefer passing the command class — the name derives from the class's own signature, so the call site survives renames and minification. A raw name string is also accepted for genuinely dynamic dispatch:

```ts
await app().callCommand('calendar:sync', ['google']);
```

Parameters are argv-style strings, exactly what you would type after the command name in a terminal. The call runs the full pipeline — parse, validation, DI, exception handling — and returns `{ exitCode }` instead of exiting the process. A throw inside the command comes back as its exit code, never as a throw into the caller. The command's output writes to the process's stdout/stderr.

`app().handleCommand(argv)` is the lower-level sibling used by entry files: it takes one whole argv (command name included) and returns the exit code.

### A command called in-process

A command called this way from inside a request — an HTTP request, or the run of a command that runs in a request scope — belongs to its caller's request. It runs in a scope of its own, opened inside the caller's:

- **It shares its caller's objects.** A row or an entity the caller loaded through a repository can be read and changed inside the command, and the caller can read and change one the command loaded.
- **It has a unit of work of its own.** The command's `commit()` writes what the command staged, and the caller's `commit()` what the caller staged. Staging an object the other's unit of work tracks is refused with [`CrossRequestEntityError`](../database/errors.md#crossrequestentityerror): stage it where it was loaded, or find it again through the command's own repositories. An object made but not yet committed is tracked by neither, so stage a new object in only one of them.
- **Its request-scoped services are its own.** It has its own per-invocation store, so a request-scoped service it resolves is a fresh instance, not its caller's, and its scope ends with its own outcome when it returns. A manual transaction it leaves open is rolled back when its own scope ends, while its caller's scope still runs ([Transactions — the leak net](../database/transactions.md#the-leak-net)).
- **What spans the request reaches it.** Sticky read-your-writes routing is shared both ways ([Read/write splitting](../database/read-write-splitting.md)); a `commit()` inside the command is refused with [`ManualTransactionOpenError`](../database/errors.md#manualtransactionopenerror) while its caller holds a manual transaction open on that commit's connection; and called inside a transaction, its queries join it ([Transactions](../database/transactions.md)).
- **Await the call.** The command's objects belong to its caller's request, so once that request has ended they can no longer be read: a command that outlives its caller — left running when the caller returns, or called later from a timer — is refused with [`RequestOwnedObjectError`](../database/errors.md#requestownedobjecterror) (`request-ended`) when it loads a row or reads one it holds, though its own scope is live. Work meant to outlive its caller is a job: queue it with `this.queue()`, and on a database connection a worker runs it in a request scope of its own ([Jobs](../queue/jobs.md)). Otherwise await the command, or run the work through `container.runInScope()`.

A command that declares `runsInRequestScope = false` is the exception: it leaves its caller's scope altogether ([Commands that run outside a request scope](#commands-that-run-outside-a-request-scope)). A command called where no request runs — from a timer or a listener a module's `boot()` hook set, or from a command that declares `runsInRequestScope = false` — is a request of its own, as it is from the command line. [Where state lives](../database/orm/where-state-lives.md) teaches how objects move between a request's scopes, and `container.runInScope()` for work that is a request of its own.

---

## Related

- [Signatures](./signatures.md) — everything `defineSignature` accepts, and the rules the builder enforces at declaration time.
- [Input and validation](./input-and-validation.md) — reading parsed argv through the typed `Input`, and validating it with a schema.
- [Output](./output.md) — the `ConsoleIo` facade behind `this.io`.
- [Exception handling](./exception-handling.md) — what happens when `handle()` throws, and how to shape it.
- [Serve and production](./serve-and-production.md) — how commands dispatch from a compiled production bundle.
- [The application layer](../core-concepts/application-layer.md) — the commit methods a command shares with services, handlers, controllers and middleware.
- [The unit of work](../database/orm/unit-of-work.md) — what a command's `commit()` writes, and the request-end report.
- [Where state lives](../database/orm/where-state-lives.md) — a command called in-process, its caller's objects, and `container.runInScope()`.
- [Events — Dispatching](../events/dispatching.md) — what `this.dispatch()` guarantees, and what it refuses.
- [Jobs](../queue/jobs.md) — the job a command queues with `this.queue()` for work that should outlive it, and a command that queues one by hand.
- [Uncaught failures](../system/uncaught-failures.md) — a failure from work a command did not await, and `app.onTerminationRequest()` for a command that runs until it is told to stop.
