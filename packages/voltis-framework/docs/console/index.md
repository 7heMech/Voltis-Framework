# Console

Voltis ships a first-class command-line channel. Commands are plain classes with a typed signature; the framework discovers them automatically, parses argv against the signature, injects dependencies into the constructor and `handle()`, and translates the outcome into a process exit code.

```bash
bun voltis list                     # every available command
bun voltis calendar:sync google     # run a command
bun voltis calendar:sync --help     # per-command help, rendered without booting your app
bun voltis serve                    # boot the app and start the HTTP server
bun voltis dev                      # develop: the server, started again on each change
```

## Why it exists

HTTP is one interface to an application; the terminal is another. The console channel gives the same application a second entry point — same container, same config, same validation and exception machinery — without the HTTP kernel, middleware pipeline, or a bound socket ever being involved. A userland command run from the terminal runs against a booted `Application`, while the framework's bootless commands run with none ([The two dispatch tiers](./serve-and-production.md#the-two-dispatch-tiers)); only `serve` goes on to bind a socket.

## A first command

Drop a class into `modules/<Module>/Interface/Commands/` (or `shared/Interface/Commands/`) — no registration step:

```ts
import { Input } from 'voltis/console';
import { defineSignature } from 'voltis/console';
import { ConsoleCommand } from '@shared/Interface/Commands/ConsoleCommand';

export class SendEmailsCommand extends ConsoleCommand
{
    public static readonly signature = defineSignature('email:send')
        .argument('user', { description: 'The user id' })
        .option('queue', { shortcut: 'Q', default: 'transactional' })
        .flag('dry-run');

    public static readonly description = 'Send queued emails to a user.';

    public async handle(input: Input<typeof SendEmailsCommand.signature>): Promise<number>
    {
        this.io.info(`Sending to user ${input.argument('user')} via ${input.option('queue')}...`);

        return this.succeed('Sent.');
    }
}
```

```bash
bun voltis email:send 42 --queue=priority
bun voltis email:send 42 -Q priority --dry-run
```

`input.argument('user')` is typed `string`, `input.option('queue')` is typed `string` (it has a default), and `input.option('dry-run')` is typed `boolean` — all derived from the signature declaration, with no casts.

## Console topics

- [Writing commands](./commands.md) — the `Command` base class, auto-discovery, dependency injection, exit codes, committing what a command staged, signal trapping, and calling commands from application code.
- [Signatures](./signatures.md) — the typed `defineSignature` builder: arguments, options, flags, shortcuts, defaults, and the naming rules the builder enforces.
- [Input and validation](./input-and-validation.md) — the typed `Input` view over parsed argv, and `CommandValidation` for schema-validating command input.
- [Output](./output.md) — `ConsoleIo`: write verbs, verbosity and `--quiet` gating, colour control, tables, boxes, spinners, progress bars, and task lists.
- [Prompts](./prompts.md) — interactive questions, non-interactive semantics, Ctrl+C cancellation, and auto-prompting for missing arguments.
- [Exception handling](./exception-handling.md) — the console exception channel: per-command handlers, app-wide mappings, and the default handler's exit-code contract.
- [Configuration](./configuration.md) — `config/console.ts`, the `CONSOLE_*` environment variables, the userland `ConsoleKernel` fields, and the global flags every command accepts.
- [Generators](./generators.md) — `create:command`, `create:controller`, `create:facade`, `create:middleware`, `create:request`, `create:table`, `create:repository`, and `create:resource`: what each writes, the refusals, and writing your own.
- [Validating schemas](../database/schema/validating-schemas.md) — `schema:validate`: the app's `table()` declarations checked against each other, bootless and from source.
- [Migrations](../database/migrations.md) — `db:migrate`, which runs the app's migrations in `database/migrations/` that have not run on the database yet: the basic support the MVP ships, until full migrations land.
- [Key management](./key-management.md) — `key:generate` and `key:rotate`, and the guarantees of the `.env` editor behind them.
- [`voltis dev`](./dev.md) — the command to develop with: what restarts the server, the Vite development server beside it, the browser's reload, stopping, and running it in a container or on macOS.
- [Serve and production](./serve-and-production.md) — `voltis serve`, the two dispatch tiers, running commands from a compiled production bundle, and boot-log suppression.
- [Detached server management](./detached-server.md) — `server:start` / `server:stop` / `server:status` / `server:restart`: running the HTTP server as a managed background process, the instance files, and the single-instance guard.
- [Jobs and Queues](../queue/index.md) — the queue's commands: `queue:install-tables`, `queue:work`, `queue:start` / `queue:stop` / `queue:restart` / `queue:status` for workers in the background, and `queue:stats`, `queue:failed` and `queue:retry` for what the queue holds.
- [Sessions — Commands and pruning](../session/commands-and-pruning.md) — the session's commands: `session:install-table`, `session:prune`, and `session:revoke` to sign users out.
- [Authentication — Setting up](../auth/setting-up.md#installing-the-tables) — auth's commands: `auth:install-tables`, which creates the users table the app gives `Auth.configure()`, with the columns auth needs, and the tables auth keeps its reset links, magic links and verification codes in, and names the columns of the app's own it left to add (`--print` shows the SQL), and `auth:prune`, which deletes the links and codes that have expired, and the changes of email address that waited too long to be confirmed ([Pruning](../auth/setting-up.md#pruning)). A new app's starter kit adds `users:install`, which runs `auth:install-tables` and then adds the kit's own columns ([The starter kit](../auth/starter-kit.md)).
- [Mail — The mail history](../mail/mail-history.md) — the mail history's commands: `mail:install-table`, which creates the table the record of sent mail is kept in (`--print` shows the SQL), and `mail:prune`, which deletes its old rows.

## Command lifecycle at a glance

1. `bin/voltis` (or the compiled bundle) receives argv.
2. Global flags (`--help`, `-q`, `-v`, ...) are collected.
3. The command manifest — compiled from your command classes' static signatures — resolves the name. `list` and `--help` render from the manifest alone, without loading a single command class.
4. For a real dispatch, the command's class loads, argv parses against its signature (when the only parse errors are missing required arguments, a command that opts in to [auto-prompting](./prompts.md#auto-prompting-for-missing-arguments) asks for them in an interactive run), and the invocation's [request scope](../core-concepts/facades-and-helpers.md#the-request-scope) opens — on the application tier, unless the command opts out of one; then the command is built (a userland command by the container, with its constructor dependencies), declared validation runs, and `handle()` executes.
5. The return value becomes the exit code: a number passes through, `void` means `0`, and thrown errors route through the console exception chain.
