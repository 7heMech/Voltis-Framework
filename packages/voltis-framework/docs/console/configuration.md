# Configuration

The console channel is configured in three places: `config/console.ts` for settings, the userland `ConsoleKernel` for declarations, and per-run global flags that override both.

## `config/console.ts`

A required config file — like every `config/*.ts`, the boot fails loudly (`ConsoleConfigMissingError`) if it is absent:

```ts
import { env } from 'voltis/config';

export const consoleConfig = {
    // 'auto' detects a TTY; --ansi / --no-ansi beat this per run.
    ansi: env<'auto' | 'always' | 'never'>('CONSOLE_ANSI', 'auto'),

    // Set false in cron/CI images so prompts never wait on stdin.
    interactive: env<boolean>('CONSOLE_INTERACTIVE', true),

    // Gates the figlet banner on the booted app's command listing.
    banner: env<boolean>('CONSOLE_BANNER', true),
};
```

| Key | Values | Meaning |
| --- | --- | --- |
| `console.ansi` | `'auto'` \| `'always'` \| `'never'` | Colour/styling mode for a command's output. |
| `console.interactive` | `boolean` | Whether prompts may ask; `false` gives every command `--no-interaction` semantics. |
| `console.banner` | `boolean` | Whether the big-letter banner renders on the command listing. |

The settings are read when a command runs on the booted application: a userland command, `serve`, the queue's application-tier commands such as `queue:work`, and anything else run through the app's own entry (`bun main.ts`) that is not on the bootless tier. A framework command on the bootless tier (`queue:start`, `server:stop`, `key:generate`, `build`, the generators and the rest) reads no config, whichever entry runs it: `bun voltis`, `bun main.ts` or the compiled bundle. `bun voltis` also answers the bare listing, `list` and `--help` before any config is loaded. These all take the defaults (`'auto'`, `true`, `true`), and the per-run flags below (`--ansi`, `--no-ansi`, `-n`) are the way to change them there ([The two dispatch tiers](./serve-and-production.md#the-two-dispatch-tiers)).

The backing environment variables (`CONSOLE_ANSI`, `CONSOLE_INTERACTIVE`, `CONSOLE_BANNER`) are declared in `env.schema.ts` with defaults, so none are required in `.env`.

## The userland `ConsoleKernel`

`bootstrap/ConsoleKernel.ts` extends `ConsoleKernelDefinition` and customises the channel by declaring fields — every field is optional, and the framework wires them automatically:

```ts
import type { CommandClass, ConsoleExceptionHandlerMapping } from 'voltis/console';
import { ConsoleKernelDefinition } from 'voltis/console';

export class ConsoleKernel extends ConsoleKernelDefinition
{
    // Explicit command classes OUTSIDE the scanned paths (e.g. shipped
    // by a package). Auto-discovered commands never need listing here.
    protected override readonly commands: readonly CommandClass[] = [
        // ThirdPartyPackageCommand,
    ];

    // Console-channel exception handlers — prototype-chain dispatch,
    // closest registered ancestor wins.
    protected override readonly exceptionHandlers: readonly ConsoleExceptionHandlerMapping[] = [
        // { exceptions: [DomainException], handler: AuditConsoleExceptionHandler },
    ];

    // Shorthand aliases, expanded before command resolution.
    protected override readonly aliases: Readonly<Record<string, string>> = {
        // sync: 'calendar:sync',
    };
}
```

A fourth field, `discoverCommands`, defaults to `true`; set it to `false` to stop discovered commands from running — only framework commands and explicitly listed classes run. `bun voltis`, `bun voltis list` and `--help` still scan for discovered commands and list them.

A command registered here, and an alias, are listed and helped on the app's own entry (`bun main.ts list`, `bun main.ts <name> --help`). `bun voltis list` and `bun voltis <name> --help` run before the app's kernel loads, so they do not show them yet (*Not yet implemented*); running one through `bun voltis` works.

## Global flags

Every command implicitly accepts the framework-owned flags. They are collected before parsing, so they never appear in a signature (and signature names that collide with them are rejected):

| Flag | Meaning |
| --- | --- |
| `-h`, `--help` | Show the command's help, rendered from its signature. |
| `-q`, `--quiet` | Suppress all output except errors and alerts. |
| `-n`, `--no-interaction` | Never ask interactive questions. |
| `-v` / `-vv` / `-vvv`, `--verbose` | Raise output verbosity (verbose / very verbose / debug). |
| `--ansi` / `--no-ansi` | Force colour on or off, beating `console.ansi`. |
| `-V`, `--version` | Print the framework version (answered by `bun voltis`; the app's own entry accepts the flag and ignores it). |

`--quiet` wins over any `-v` stacking, and flags after a bare `--` are treated as positional values, not globals. Verbosity also controls how much of the application's *boot narrative* reaches the terminal — see [Serve and production](./serve-and-production.md#boot-logs-and-command-output).

Inside a command, the resolved values surface on `CommandContext`:

```ts
public async handle(input: Input, context: CommandContext): Promise<void>
{
    context.verbosity;      // the resolved Verbosity level
    context.quiet;          // boolean
    context.interactive;    // boolean
    context.commandName;    // e.g. 'calendar:sync'
    context.basePath;       // the application root
    context.application;    // the booted Application — null on the bootless tier
}
```

---

## Related

- [Output](./output.md#verbosity-and-quiet) — how the verbosity and ANSI settings gate every write verb.
- [Prompts](./prompts.md#non-interactive-runs-never-hang) — what `console.interactive` and `-n` change.
- [Exception handling](./exception-handling.md#app-wide-mappings) — the `exceptionHandlers` field in detail.
- [Config and env in production](../deployment/config-and-env-in-production.md) — the fail-loud contract `config/console.ts` participates in.
- [Kernels](../system/kernels.md) — how kernel definitions flow into the runtime at boot.
