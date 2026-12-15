# Voltis config and console

This is guidance for an AI agent building an application with Voltis, shipped with the framework in `node_modules/voltis/agents/rules/`. It is not a rule for working on the framework itself.

Read it before adding a setting or an environment variable, writing a console command, logging, or building and deploying the app.

## Settings

Every value the app reads from outside its code takes one path: declared in `env.schema.ts`, read with `env()` in a `config/*.ts` file, and read everywhere else with `config('namespace.key')`.

| What | Where it lives | How code reads it |
| --- | --- | --- |
| An environment variable | Declared in `env.schema.ts`; set in `.env` or in the server's environment | `env('NAME')`, only inside `config/*.ts` |
| A setting of the app | `config/<namespace>.ts`, one named export | `config('namespace.key')`, anywhere after boot |
| A module's own defaults | `modules/<Name>/config/<name>.ts`, returned from the module's `config()` hook | `config('namespace.key')` |

```ts
// env.schema.ts
import { defineEnvSchema } from 'voltis/config';

export const envSchema = defineEnvSchema({
    // …the variables the app already declares, then:
    PAYMENTS_API_KEY:    { type: 'string', optional: true, allowEmpty: false },
    PAYMENTS_TIMEOUT_MS: { type: 'number', default: 10000 },
});
```

```ts
// config/payments.ts
import { env } from 'voltis/config';

export const paymentsConfig = {
    // A secret: set it in .env or in the server's environment, never in this file.
    apiKey: env<string>('PAYMENTS_API_KEY'),
    timeoutMs: env<number>('PAYMENTS_TIMEOUT_MS', 10000),
};
```

Code then reads `config.getOrFail<string>('payments.apiKey')`, which throws `ConfigKeyMissingError` when the key is absent, or `config<number>('payments.timeoutMs')`, which returns `undefined` instead.

- **Never read `process.env` or `Bun.env`.** Only the validated tree is typed, checked at boot, and read the same way by a production build.
- **Declare every variable in `env.schema.ts`.** A field is `string`, `number`, `boolean` or `enum` (`values: [...] as const`), with a `default`, `optional: true`, or neither, which makes it required. `allowEmpty: false` refuses `NAME=`. The boot lists every missing or invalid variable at once.
- **Add each new variable to `.env.example`** with a placeholder. `.env` is not committed, and neither is a real secret.
- **The schema's default wins.** For a variable the schema declares, the second argument of `env()` only types the value, so change a default in `env.schema.ts`.
- **A module's own defaults,** which the app rarely changes, are a plain object in `modules/Orders/config/orders.ts`, returned from the module's hook: `public override config(): ConfigModuleContribution { return { orders: ordersConfig }; }`, with `ConfigModuleContribution` from `voltis/config`. The hook runs before any module's `register()`.
- **`env()` throws `EnvAccessError` outside the loading of `config/*.ts`,** a module's `config()` hook included. There, read `config('env.NAME')`.
- **Every `config/*.ts` file the app has is required.** Deleting one fails the boot with its `*ConfigMissingError`. Change a setting for a feature you do not use; never remove its file.
- **A namespace is registered once.** `config/orders.ts` beside a module hook returning `orders` fails the boot with `ConfigNamespaceCollisionError`. `env` is reserved.

## Console commands

A command is a class in `modules/<Name>/Interface/Commands/`, or `shared/Interface/Commands/` for one no module owns. It is found by scanning, so it needs no registration: `bun voltis list` shows it, and `bun voltis` runs it by its name, with its arguments after the name. `bun voltis create:command ImportOrders -m Orders` writes one, named `orders:import-orders`.

```ts
// modules/Orders/Interface/Commands/ImportOrdersCommand.ts
import { defineSignature, ExitCode } from 'voltis/console';
import type { Input } from 'voltis/console';
import { Logger } from 'voltis/logging';
import { ConsoleCommand } from '@shared/Interface/Commands/ConsoleCommand';
import { OrderImporter } from '@modules/Orders/Application/Services/OrderImporter';

export class ImportOrdersCommand extends ConsoleCommand
{
    public static override readonly displayName: string = 'ImportOrdersCommand';

    public static readonly signature = defineSignature('orders:import')
        .argument('file', { description: 'The CSV file to read' })
        .option('currency', { shortcut: 'c', default: 'GBP', description: 'The currency of the prices' })
        .flag('dry-run', { description: 'Check every row, and save nothing' });

    public static readonly description = 'Import orders from a CSV file.';

    public constructor(private readonly importer: OrderImporter, private readonly logger: Logger)
    {
        super();
    }

    public async handle(input: Input<typeof ImportOrdersCommand.signature>): Promise<number>
    {
        const file = input.argument('file');
        const summary = await this.importer.importFile(file, input.option('currency'), input.option('dry-run'));

        // this.io writes to the terminal, for the person running the command; the logger keeps a record.
        this.logger.channel('Orders').info('Orders imported from a file.', { imported: summary.imported, rejected: summary.rejected });

        if (summary.rejected > 0)
        {
            this.io.warn(`${summary.rejected} rows of ${this.io.sanitise(file)} could not be read.`);

            return ExitCode.Failure;
        }

        return this.succeed(`${summary.imported} orders imported.`);
    }
}
```

- **Extend `ConsoleCommand` from `@shared/Interface/Commands/ConsoleCommand`,** never `voltis/console`'s `Command`. Export the class.
- **Write the signature as literals.** It is read from the source without running it, so a variable or a template string in it fails. A name is lowercase kebab-case, `<area>:<action>`; the framework's own names (`serve`, `build`, `db:migrate`, the `queue:*`, `create:*` and `key:*` commands …) are taken.
- **Arguments and options arrive as strings,** flags as booleans. `.argument('file')` is required, `.argument('file', { default })` is not, `.array('files')` takes the rest; `.option('limit')` is `string | undefined` unless it has a `default`. Check input, and turn it into numbers, with a `CommandValidation` class: `await input.validate(ImportOrdersValidation)`.
- **The constructor is injected**, as a controller's is, and so are `handle()`'s parameters, by their types.
- **Run text from outside the process through `this.io.sanitise()`** before printing it: an argument, a file's lines, a value read from the environment.
- **A command runs in a request scope of its own,** with `this.commit()`, `this.dispatch()` and `this.queue()`. Await all of its work before `handle()` returns.
- **Code can call it:** `await app().callCommand(ImportOrdersCommand, ['orders.csv'])` returns `{ exitCode }`.

| `handle()` ends with | Exit code |
| --- | --- |
| `return this.succeed(message)`, `return ExitCode.Success`, or nothing | `0` |
| `return ExitCode.Failure`, or another whole number from 0 to 255 | that number |
| `this.fail(message)` | `1`, or the code given as its second argument |
| Input that fails parsing or validation | `2` (`ExitCode.Invalid`) |
| An exception no handler claims | `1` |

## Generators

Each writes a file where it belongs and prints what to do next. Every one takes `-m <Module>` (`--module`) and `--force`; `--shared` targets `shared/` where noted.

| Command | Writes |
| --- | --- |
| `create:command` | `Interface/Commands/<Name>Command.ts` (`--shared`) |
| `create:controller`, `create:middleware`, `create:request`, `create:resource` | The class in `Interface/Controllers/`, `Middleware/`, `Requests/` or `Resources/`; `create:resource --table=<table>` types its input as the table's row |
| `create:facade` | `Interface/Facades/<Name>.ts` (`--shared`, `--helper`, `--request-scoped`) |
| `create:table` | `Infrastructure/Persistence/Schema/<Name>Table.ts` (`--shared`, `--uuid`) |
| `create:repository` | `Infrastructure/Persistence/<Name>Repository.ts`, a table repository (`--table=<table>`, `--shared`), or an aggregate repository with `--aggregate` |

A module, a job, a mail class, and the classes of the Application and Domain layers have no generator yet: write them by hand, in the folders `voltis-app-structure.md` gives.

## Logging

- **Log through the `Logger`:** injected where there is a constructor, `log()` from `voltis/logging` in a route closure or a static. `channel('Orders')` labels the record; `debug`, `info`, `notice`, `warn`, `error` and `fatal` set its level.
- **Put values in the context object,** never in the message: `info('Order refunded.', { orderId: order.getId() })`.
- **Secrets are hidden by field name.** Masking hides `password`, `token`, `authorization` and other fields in the shipped list; add the names of the app's own secret fields to `masking.fields.named` in `config/logging.ts`.
- **A channel needs declaring only for a level of its own,** in the `channels` list of `config/logging.ts`. The framework's channel names (`Application`, `HTTP`, `Database`, `Queue`, `Auth` …) cannot be configured there.
- **`fatal()` writes at once,** for an error the process will not survive. A failure no handler caught is logged by the framework already.

## Building and running in production

- **`bun run build`** runs `bun voltis build --minify`: Vite builds the front end into `public/build/`, then the server and the framework are bundled into `dist/main.compiled.js`. Build at the same absolute path the app runs from: the bundle keeps that path to find `config/` and `env.schema.ts`.
- **`bun run start`** runs the bundle, `bun dist/main.compiled.js`, from the app's root. A command runs the same way: `bun dist/main.compiled.js db:migrate`, `bun dist/main.compiled.js queue:work`.
- **Under a process manager** (systemd, Docker), give it `bun dist/main.compiled.js` in the foreground. With none, `bun voltis server:start --dist` runs it in the background.
- **Set `APP_ENV=production` and `APP_DEBUG=false`,** `APP_URL` to the public `https` address, and a production `APP_KEY` and `APP_HASH_PEPPER`.
- **In a container, set `APP_HOSTNAME=0.0.0.0`.** The default, `127.0.0.1`, answers only from inside the container.
- **`schema:validate` runs from the source only,** in development and CI.

Ship beside `dist/`:

```tree
dist/main.compiled.js    ← the server
public/                  ← the files it serves, with the front end's build in public/build/
config/                  ← every config file, which the bundle does not hold
env.schema.ts
tsconfig.json            ← the @ aliases a config file may import through
modules/                 ← the app files a config file imports (shared/ too, to be safe)
node_modules/            ← bun install --production: the config files import the framework from disk
package.json
database/migrations/     ← read by db:migrate
.env                     ← or the variables set in the environment
storage/                 ← writable: logs and the running server's files
```

## Mistakes to avoid

- `process.env.X` or `Bun.env.X` anywhere, or `env()` outside `config/*.ts`.
- A secret written into a `config/*.ts` file, `.env.example` or a test, instead of the environment.
- A `config/*.ts` file deleted because the app does not use its feature.
- A command that extends `Command` directly, is not exported, or builds its signature from a variable.
- Printing an argument or a file's text without `this.io.sanitise()`.
- `console.log` in server code, where the `Logger` belongs.
- A secret logged inside the message text, or under a field name masking does not know.
- A bundle built in one folder and run from another, or deployed without `config/`, `node_modules/` or `public/`.

## Read next

- `../../docs/config/index.md`: `env.schema.ts`, `config/*.ts` and `config()` together.
- `../../docs/config/env.md`: field types, `.env` files and which value wins.
- `../../docs/config/config-module.md`: a module's `config()` hook and its namespace.
- `../../docs/console/commands.md`: writing a command, injection, exit codes and calling one from code.
- `../../docs/console/signatures.md`: everything `defineSignature` accepts.
- `../../docs/console/generators.md`: each `create:*` command and what it writes.
- `../../docs/logging/index.md`: levels, channels and the configuration file.
- `../../docs/getting-started/running-your-app.md`: building, shipping and running in production.
- `../../docs/deployment/config-and-env-in-production.md`: what a server needs, and the deployment checklist.
