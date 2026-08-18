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

Command names group into namespaces with a colon: `calendar:sync`, `calendar:sort`, `key:generate`. The convention is `<area>:<action>` — the area is usually the module that owns the command — and deeper nesting is allowed (`queue:work:retry`). Namespacing is more than a naming style; the console understands it:

- **`voltis list` groups by namespace** — commands without a namespace render first, then each namespace as its own block, so related commands read together.
- **Typing just the namespace suggests its commands** — `voltis calendar` is not a command, so the CLI answers with every `calendar:*` command as a did-you-mean suggestion.
- **Generators derive the namespace for you** — `voltis create:command SyncOrders --module=Billing` stubs `defineSignature('billing:sync-orders')`; a command generated into `shared/` gets no namespace.

Segments are lowercase kebab-case joined by colons — the full character rules live in [Signatures — naming rules](./signatures.md#naming-rules).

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
- **`handle()` parameters** resolve by declared type: `Input`, `CommandContext`, and `ConsoleIo` are framework-provided, and anything else resolves from the container.

```ts
public async handle(
    input: Input<typeof SyncCalendarCommand.signature>,
    context: CommandContext,
    io: ConsoleIo,
    checker: CalendarEventConflictChecker
): Promise<number>
```

Every parameter is optional — declare only what the command needs, in any order. `this.io` and `this.context` are always available as instance fields regardless.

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

## Optional statics

Beyond `signature` and `description`, a command may declare:

| Static | Purpose |
| --- | --- |
| `promptForMissingInput = true` | Opt in to [auto-prompting](./prompts.md#auto-prompting-for-missing-arguments) for missing required arguments. |
| `promptText = { user: 'Which user id?' }` | Per-argument question text for auto-prompt. |
| `validation = SendEmailsValidation` | A [`CommandValidation`](./input-and-validation.md#commandvalidation) class run before `handle()`. |
| `exceptionHandler = RetryAdviceHandler` | A per-command [exception handler](./exception-handling.md#per-command-handlers). |
| `runsInRequestScope = false` | Opt out of the per-invocation [request scope](../core-concepts/facades-and-helpers.md#the-request-scope). On by default — one invocation is the console channel's "request". Declare `false` only for long-running hosts whose `handle()` deliberately never settles (the framework's `serve` does): a scope around a never-returning handler would stay active for the whole process. A frameless command runs without a per-invocation store, and request-scoped reads inside it fail loud. |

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

A route handler, job, or scheduler can invoke a command programmatically on the booted app:

```ts
import { app } from 'voltis/system';
import { SyncCalendarCommand } from '@modules/Calendar/Interface/Commands/SyncCalendarCommand';

const { exitCode } = await app().callCommand(SyncCalendarCommand, ['google', '--dry-run']);
```

Prefer passing the command class — the name derives from the class's own signature, so the call site survives renames and minification. A raw name string is also accepted for genuinely dynamic dispatch:

```ts
await app().callCommand('calendar:sync', ['google']);
```

Parameters are argv-style strings, exactly what you would type after the command name in a terminal. The call runs the full pipeline — parse, validation, DI, exception handling — and returns `{ exitCode }` instead of exiting the process. The command's output writes to the process's stdout/stderr.

`app().handleCommand(argv)` is the lower-level sibling used by entry files: it takes one whole argv (command name included) and returns the exit code.

---

## Related

- [Signatures](./signatures.md) — everything `defineSignature` accepts, and the rules the builder enforces at declaration time.
- [Input and validation](./input-and-validation.md) — reading parsed argv through the typed `Input`, and validating it with a schema.
- [Output](./output.md) — the `ConsoleIo` facade behind `this.io`.
- [Exception handling](./exception-handling.md) — what happens when `handle()` throws, and how to shape it.
- [Serve and production](./serve-and-production.md) — how commands dispatch from a compiled production bundle.
