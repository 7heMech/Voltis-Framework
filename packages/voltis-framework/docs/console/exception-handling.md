# Exception handling

An error thrown from a command routes through the console exception chain — the CLI analogue of the [HTTP exception pipeline](../core-concepts/exceptions.md), with an exit code where HTTP has a response.

## The chain

An uncaught error from a running command meets these layers, closest first:

1. **The command's own handler** — declared via `static exceptionHandler` on the command class.
2. **App-wide mappings** — declared on the userland `ConsoleKernel` in `bootstrap/ConsoleKernel.ts`.
3. **The framework default** — always runs as the safety floor for anything unclaimed.

The guarantee covers the whole dispatch pipeline, not just your `handle()` method: a failure during command resolution, class loading (a command file with a broken import), argv parsing, or the list/help views still renders cleanly and produces a deterministic exit code. Those pre-command failures go straight to the framework default handler — the command's own handler and the app-wide mappings interpret failures of a *running* command, and no command was running yet.

A command that runs with no request scope meets the framework default alone, too: one declaring [`runsInRequestScope = false`](./commands.md#commands-that-run-outside-a-request-scope), whether run from the command line or called in-process, and any command on the [bootless tier](./serve-and-production.md#the-two-dispatch-tiers). Its own handler and the app-wide mappings are resolved through the invocation's request scope, so neither runs there.

The bootless tier holds the framework's own commands that run without booting the app (`queue:start`, `queue:stop`, `queue:restart`, `queue:status`, the `server:*` and `key:*` commands, `build`, `compile`, `schema:validate` and the generators), and it is the same whichever entry runs them: `bun voltis`, the app's `main.ts` through `runFromCommandLine()`, or the compiled bundle. This matters only to an app that mapped a handler for an error one of these commands throws: such a mapping never runs for them, and the default handler decides.

An error from work a command does not await — a promise it never awaits, a timer it sets — reaches none of these layers. In a one-shot command the runtime prints it and exits `1`; in a long-running command such as `queue:work`, the framework logs it and decides by its kind ([Uncaught failures](../system/uncaught-failures.md)).

An event listener that fails during `this.dispatch()` reaches this chain as if `handle()` had thrown its error. One that fails once a commit has stood is logged instead, unless `afterCommitHookFailure` is `"throw"` ([Events after a commit](../events/events-after-a-commit.md#when-a-delivery-fails)).

A handler that itself crashes is contained: the crash is logged at error level — an app-wide handler's crash is also printed to stderr — and the default handler still renders the original error. The original is never logged twice — if the crashing handler had already reported it, the floor skips its own report.

## Writing a handler

A console handler extends `ConsoleExceptionHandler` and follows the same two-method contract as every Voltis exception handler: `report()` declares the log entry, `render()` shapes the outcome — here, an **exit code** instead of an HTTP response. Returning `null` from `render()` passes the error to the next layer.

```ts
import { CommandContext, ConsoleExceptionHandler } from 'voltis/console';
import { ExceptionReport } from 'voltis/exceptions';

export class ProviderOutageHandler extends ConsoleExceptionHandler
{
    public override report(error: unknown, _context: CommandContext): ExceptionReport
    {
        return ExceptionReport.warn('Calendar provider unreachable during sync.');
    }

    public override async render(error: unknown, context: CommandContext): Promise<number | null>
    {
        context.io.error('The provider is unreachable — try again in a few minutes.');

        return 75;      // claim the outcome with an exit code
    }
}
```

Two patterns, exactly as on the HTTP side:

- **Render + report** — override both; `render()` returns the exit code and the default handler is skipped.
- **Reporting-only** — override only `report()`; the base `render()` returns `null`, so the error falls through to the next layer for rendering while your handler writes its domain-specific log entry.

## Per-command handlers

```ts
export class SyncCalendarCommand extends ConsoleCommand
{
    public static override readonly exceptionHandler = ProviderOutageHandler;
    // ...
}
```

The per-command handler gets first chance at anything thrown once the command is built — by its declared validation or its `handle()` — when the command runs in a request scope (the default). A failure constructing the command, a constructor dependency that throws for example, goes to the app-wide mappings and the default handler. It is inherited by subclasses via static inheritance — declare it once on a base command and every concrete subclass picks it up.

## App-wide mappings

Declared on the userland `ConsoleKernel`, mapping one or more exception classes to a handler:

```ts
import type { CommandClass, ConsoleExceptionHandlerMapping } from 'voltis/console';
import { ConsoleKernelDefinition } from 'voltis/console';
import { DomainException } from 'voltis/exceptions';
import { AuditConsoleExceptionHandler } from '@shared/Interface/Exceptions/AuditConsoleExceptionHandler';

export class ConsoleKernel extends ConsoleKernelDefinition
{
    protected override readonly exceptionHandlers: readonly ConsoleExceptionHandlerMapping[] = [
        { exceptions: [DomainException], handler: AuditConsoleExceptionHandler },
    ];
}
```

Dispatch walks the thrown exception's prototype chain and runs the **closest registered ancestor** — a specific class always beats its base, regardless of registration order. Registering a base class therefore catches its whole family: `DomainException` above matches every domain exception, and `{ exceptions: [ConsoleError] }` would claim the entire console error family. Mapping the same exception class twice is rejected at boot with a `DuplicateExceptionMappingError` naming both handlers.

Handlers resolve through the container, so they can constructor-inject services.

## The default handler

The floor beneath everything unclaimed. Its contract:

| Thrown | Rendered as | Exit code |
| --- | --- | --- |
| `ValidationException` | `Invalid input:` + styled per-field errors | `2` |
| `CommandFailedError` (a deliberate `this.fail(...)`) | its message, no stack trace | the code it carries (default `1`) |
| `PromptCancelledError` (Ctrl+C mid-prompt) | a muted `Cancelled.`, not reported | `130` |
| Any other `ConsoleError` (framework console errors) | its curated message (class name + stack from `-v`) | `1` |
| Anything else | error line (stack trace from `-v`) | `1` |

Expected outcomes — bad input, a deliberate `fail()`, a cancelled prompt, a prompt refused in a non-interactive run — stay quiet in the logs, mirroring how the HTTP handler treats expected 4xx outcomes; unexpected crashes report at error level, with the error itself in the entry's context, so the log writes its stack, its own fields and its cause chain. On the bootless tier (no booted application) rendering still happens but nothing is logged — there is no logger to write to.

Everything the default handler prints is defanged before it reaches the terminal: control characters (the ANSI/CSI/OSC escape introducers) are stripped from error messages and stack traces, so an exception that embeds untrusted input cannot inject escape sequences. Genuine newlines and tab alignment in multi-line messages are preserved. Handlers you write yourself should do the same with [`io.sanitise()`](./output.md#echoing-untrusted-input) when a message embeds input the command did not author.

One failure renders here **without** consulting your handlers, by design: dispatching a command against a **disposed service container** (typically `Application.callCommand` after `shutdown()` has settled). A command that runs in a request scope (the default) fails loud at scope creation — `Cannot open a request scope on a disposed service container`, exit `1` — before any userland handler is considered, because handlers are themselves resolved through the container and none could be constructed against a disposed one. If a handler you expected to run did not, and the message above is in the output, the command was dispatched after the application shut down — fix the call ordering rather than the handler.

---

## Related

- [Writing commands](./commands.md#exit-codes) — `fail()`, `succeed()`, and the exit-code vocabulary the handlers speak.
- [Writing commands — commands that run outside a request scope](./commands.md#commands-that-run-outside-a-request-scope) — the commands whose throw meets only the default handler.
- [Configuration](./configuration.md#the-userland-consolekernel) — where the `exceptionHandlers` field lives alongside the kernel's other declarations.
- [Exceptions](../core-concepts/exceptions.md) — the channel-agnostic `report()` / `ExceptionReport` contract shared with HTTP handlers.
- [Prompts](./prompts.md#cancellation-is-one-path) — where `PromptCancelledError` comes from.
- [Uncaught failures](../system/uncaught-failures.md) — errors from work a command does not await, which reach none of these layers.
