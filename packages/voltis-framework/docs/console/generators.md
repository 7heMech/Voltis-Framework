# Generators

The `create:*` commands scaffold userland files into the conventional [module structure](../core-concepts/modules.md). Each renders a stub, refuses to overwrite silently, and prints the path it wrote — then, when the new file needs a first run or some wiring, what to do next.

```bash
bun voltis create:command SyncCalendar --module=Calendar
bun voltis create:controller LinkController -m Links
bun voltis create:facade Cart -m Billing --helper
bun voltis create:facade Visit -m Calendar --request-scoped --helper
bun voltis create:middleware RateLimit -m Api
bun voltis create:request StoreLinkRequest -m Links
bun voltis create:table CalendarEvents -m Calendar
```

## The shared surface

Every generator accepts:

| Input | Meaning |
| --- | --- |
| `name` (argument) | The class name — accepted in any casing (`SyncCalendar`, `sync-calendar`, `syncCalendar` all derive the same class). The artefact suffix is appended when missing and never doubled: `SyncCalendar` and `SyncCalendarCommand` both produce `SyncCalendarCommand`. A name that is only the artefact word (`command`, `Middleware`) is rejected — nothing would remain once the suffix is applied, so name the thing itself. `create:table` takes the table's name instead. |
| `--module`, `-m` | The target module. When omitted in an interactive run, the generator scans `modules/` and asks; with a single module it targets it automatically; non-interactive runs must pass it explicitly. |
| `--force` | Overwrite an existing file. Without it, an existing target fails loudly and the file is untouched. |

Generators run on the bootless tier — they need a Voltis app root (fails loudly outside one), but no config, `.env`, or boot.

## What each command writes

| Command | Target | Notes |
| --- | --- | --- |
| `create:command` | `modules/<Module>/Interface/Commands/<Name>Command.ts` | Also accepts `--shared` to target `shared/Interface/Commands/` instead. The generated signature name is `<module>:<kebab-name>` (`calendar:sync-calendar`), or just `<kebab-name>` for shared commands. |
| `create:controller` | `modules/<Module>/Interface/Controllers/<Name>Controller.ts` | Mirrors the documented controller pattern, `bindController` included. |
| `create:facade` | `modules/<Module>/Interface/Facades/<Name>.ts` | A slot-backed static facade with a **plain** class name (`Cart`, never `CartFacade` — the empty suffix is deliberate). Accepts `--shared` for `shared/Interface/Facades/`, `--helper` to co-export the camelCase helper twin, and `--request-scoped` to emit the per-request family (a recipe-bound facade resolving through the request scope) instead of the singleton one. See [Facades & Helpers](../core-concepts/facades-and-helpers.md). |
| `create:middleware` | `modules/<Module>/Interface/Middleware/<Name>Middleware.ts` | The standard middleware shape. |
| `create:request` | `modules/<Module>/Interface/Requests/<Name>Request.ts` | Extends `RequestValidation` with an example `v.schema`. |
| `create:table` | `modules/<Module>/Infrastructure/Persistence/Schema/<Name>Table.ts` | A `table()` declaration exporting a camelCase reference over the snake-cased table name, with an `idPrimaryKey()` and `timestamps()`; `--uuid` swaps in `uuidPrimaryKey()`, `--shared` targets `shared/Infrastructure/Persistence/Schema/`. Its `name` is the table's: `CalendarEvents` and `calendar-events` both declare `'calendar_events'` and export `calendarEvents`, and a leading acronym is lowered as one word (`HTTPLog` exports `httpLog` over `'http_log'`). A name whose export would be a reserved word, or one of the identifiers the file imports (`table`, `idPrimaryKey`, `uuidPrimaryKey`, `timestamps`), is refused. The one generator that targets a layer other than `Interface/` — see [Schema files and validation](../database/query-builder/schema-files-and-validation.md#createtable). |

A successful run prints `<Label> created: <path>` — `Command created: modules/Calendar/Interface/Commands/SyncCalendarCommand.ts` — and then what to do next, where there is something:

- `create:command` prints the command that runs the new command, under `Next, run:`.
- `create:controller`, `create:facade` and `create:table` print instructions under `Next steps:` — register a route for the controller; replace the facade's service alias and bind the facade; declare the table's columns, import the declaration where it is queried, and check it with `schema:validate`.
- `create:middleware` and `create:request` print the path alone.

A generated command is live immediately — discovery picks it up on the next `voltis` invocation, no registration:

```bash
$ bun voltis create:command Demo --module=Calendar
$ bun voltis calendar:demo
```

## When a generator refuses

A refused run writes no file. The framework's generators run bootless, so the [default handler](./exception-handling.md#the-default-handler) renders every refusal: it prints the message and exits `1`. A custom generator's refusals pass through your handlers first, like any command's. Every error in the table is exported from `voltis/console`, so a handler can map one by class.

| Refused when | Error | Message |
| --- | --- | --- |
| The name cannot become a class | `InvalidGeneratorNameError` (`invalid-generator-name`) | `Cannot derive a class name from '<name>'.`, then a guidance — see [A name that cannot become a class](#a-name-that-cannot-become-a-class) |
| The target file exists and `--force` is absent | `GeneratorTargetExistsError` (`generator-target-exists`) | `'<path>' already exists. Pass --force to overwrite it.` |
| The run is outside an app root — no `package.json` or no `bootstrap/App.ts` | `NotAVoltisAppRootError` (`not-a-voltis-app-root`) | `'<path>' does not look like a Voltis application root (expected a package.json and a bootstrap/App.ts). Run generators from your app's root directory.` |
| `--module` names no directory under `modules/` | `CommandFailedError` (`command-failed`), from `fail()` | `Module '<name>' does not exist under modules/. Available modules: <names>.` — or, when there are none, `No modules exist yet — create the module directory first.` in place of the list |
| There is no module to target, and no `--shared` | `CommandFailedError` (`command-failed`), from `fail()` | `No modules exist under modules/ yet. Create a module directory first, or pass --shared where supported.` |
| Several modules, no `--module`, and a non-interactive run | `NonInteractivePromptError` (`non-interactive-prompt`) | `Cannot prompt for '--module' while running non-interactively. Provide the value explicitly, or remove --no-interaction / run in a TTY.` — see [Prompts](./prompts.md#non-interactive-runs-never-hang) |
| A `{{ token }}` in the stub has no value | `StubRenderingError` (`stub-rendering-failed`) | `Stub rendering is missing values for: <tokens>. Every {{ token }} in a stub template must have a matching token entry.` |
| The target resolves outside `modules/` or `shared/` | `GeneratorPathEscapeError` (`generator-path-escape`) | `Refusing to generate '<path>' — it resolves outside '<directory>'. Generated artefacts must stay inside the application tree they target.` |

`StubRenderingError` and `GeneratorPathEscapeError` never fire for the framework's generators. Only a [custom generator](#writing-your-own-generator) can reach them: its stub and `stubTokens()` can disagree, and its `targetDirectory()` or `deriveClassName()` can aim outside the app.

### A name that cannot become a class

To derive a class name, every character other than an ASCII letter or digit separates words, then each word's first letter is upper-cased and the words are joined — `send_emails`, `send emails!` and `sendEmails` all derive `SendEmails`. `InvalidGeneratorNameError` refuses a name when the result is not an identifier, or when nothing but the artefact word is left. Its message is `Cannot derive a class name from '<name>'.`, followed by one guidance per cause:

| Cause | Guidance |
| --- | --- |
| Nothing is left, or the result starts with a digit (`!!!`, `🙂`, `2fast`) | `Use letters, digits, dashes, or underscores, starting with a letter (e.g. 'SendEmails' or 'send-emails').` |
| The name is only the artefact word (`command`, `Middleware`) | `'<name>' names only the artefact type — nothing remains once the '<Suffix>' suffix is applied. Name the thing itself (e.g. 'SyncOrders' becomes SyncOrders<Suffix>).` |
| `create:table` only: the export would be a reserved word or one of the file's own imports (`class`, `NULL`, `timestamps`) | `'<name>' would export the declaration as '<const>', which is a reserved word or one of the identifiers the generated file imports. Name the table itself (e.g. 'Classes' or 'ClassRooms').` |

The class is exported from `voltis/console`, so a custom generator's own name rules throw it with a guidance of their own — see [the worked example](#a-worked-example).

## Writing your own generator

`Generator` (exported from `voltis/console`) is the abstract base the `create:*` commands share. A custom generator is a userland command like any other: an exported class in `Interface/Commands/` with a static `signature`, found by [discovery](./commands.md#where-commands-live--auto-discovery). It therefore runs on the application tier and boots your app first, where the framework's own generators run bootless. Give it a name in your app's own namespace, clear of the framework's `create:*` commands.

### What the base does

`handle()` belongs to the base, and runs the same steps for every generator:

1. Checks the working directory is a Voltis app root.
2. Derives the class name from the `name` argument, through `deriveClassName()`.
3. Resolves the target: the shared tree with `--shared` where supported, otherwise `--module`, the only module, or a prompt.
4. Renders the stub: `stubTemplate()`, filled from `stubTokens()`.
5. Runs the `Creating directories` and `Writing <path>` tasks. The write is an exclusive create, so an existing file fails it and stays untouched; `--force` makes it a plain write.
6. Prints `<Label> created: <path>`, then the next steps under `nextStepsLead()`.

The base reads its inputs by name, so the signature declares them: a `name` argument, a `module` option with the `m` shortcut, a `force` flag, and a `shared` flag when `supportsSharedTarget()` returns `true`.

### The members

A generator supplies the abstract members:

```ts
// Illustrative — the abstract members a subclass provides.
protected artefactLabel(): string;              // 'Command' — the success line's label
protected classNameSuffix(): string;            // 'Command' — appended when missing, never doubled
protected targetDirectory(): readonly string[]; // ['Interface', 'Commands'] — under the module root, or shared/ with --shared
protected stubTemplate(rawInputValues: ParsedArgumentValues): string; // the template text, with {{ token }} placeholders
```

and may override the rest:

| Member | Default | Override it to |
| --- | --- | --- |
| `stubTokens(className, targetModuleName)` | `{ className }` | add template tokens — spread `super.stubTokens(...)` into the result |
| `supportsSharedTarget()` | `false` | accept `--shared` |
| `nextSteps(className, targetModuleName, rawInputValues)` | no steps | list what to do once the file is written |
| `nextStepsLead()` | `Next, run:` | lead instructions rather than shell commands — `create:controller`, `create:facade` and `create:table` return `Next steps:` |
| `deriveClassName(rawName)` | the [name rules](#a-name-that-cannot-become-a-class) | add a rule of the generator's own: call `super.deriveClassName(rawName)` first, then throw `InvalidGeneratorNameError` with a `guidance` — `create:table` refuses reserved export names this way |

`deriveKebabName(className)` is a protected helper for a CLI-name suggestion: `SendEmailsCommand` becomes `send-emails`.

`stubTemplate()` and `nextSteps()` receive the parsed input values, typed `ParsedArgumentValues` (`import type { ParsedArgumentValues } from 'voltis/console'`). A generator whose stub or steps vary by flag reads them there; one without flags omits the parameter. A `{{ token }}` in the stub with no value in `stubTokens()` fails the run with `StubRenderingError` rather than writing a broken file.

### A worked example

A generator for the domain exceptions a module raises. The stub extends `DomainException`, so the one name the base would accept but the stub cannot use is `Domain` — the class would shadow its own base — and the generator refuses it the way `create:table` refuses a reserved export. Its steps are instructions, so it leads them with `Next steps:`.

```ts
// shared/Interface/Commands/DomainExceptionCreateCommand.ts
import { defineSignature, Generator, InvalidGeneratorNameError } from 'voltis/console';

const domainExceptionStub = `import { DomainException } from 'voltis/exceptions';

export class {{ className }} extends DomainException
{
    public static readonly displayName: string = '{{ className }}';

    public constructor(message: string, options?: { cause?: unknown })
    {
        super(message, options);
        this.name = '{{ className }}';
    }
}
`;

export class DomainExceptionCreateCommand extends Generator
{
    public static readonly signature = defineSignature('app:create-exception')
        .argument('name', { description: 'The exception name (e.g. InsufficientStock)' })
        .option('module', { shortcut: 'm', description: 'Target module (prompted when omitted)' })
        .flag('force', { description: 'Overwrite the file if it already exists' });

    public static readonly description = 'Generate a domain exception class.';

    protected artefactLabel(): string
    {
        return 'Domain exception';
    }

    protected classNameSuffix(): string
    {
        return 'Exception';
    }

    protected targetDirectory(): readonly string[]
    {
        return ['Domain', 'Exceptions'];
    }

    protected stubTemplate(): string
    {
        return domainExceptionStub;
    }

    protected override deriveClassName(rawName: string): string
    {
        const className = super.deriveClassName(rawName);

        if (className === 'DomainException')
        {
            throw new InvalidGeneratorNameError(rawName, {
                guidance:
                    `'${rawName}' would name the class DomainException, the base it extends. ` +
                    "Name the rule that was broken (e.g. 'InsufficientStock').",
            });
        }

        return className;
    }

    protected override nextStepsLead(): string
    {
        return 'Next steps:';
    }

    protected override nextSteps(className: string): readonly string[]
    {
        return [
            `Throw ${className} from the aggregate whose rule it guards`,
            'Map it to a response where the interface layer handles exceptions',
        ];
    }
}
```

`bun voltis app:create-exception InsufficientStock -m Billing` writes `modules/Billing/Domain/Exceptions/InsufficientStockException.ts`, prints `Domain exception created:` with that path, and lists its steps under `Next steps:`. `bun voltis app:create-exception Domain -m Billing` is refused before anything is written, with the generator's own guidance; the base's own rules still apply first, so `app:create-exception exception` gets the artefact-word guidance.

---

## Related

- [Writing commands](./commands.md) — what the generated command contains and how it is discovered.
- [Facades & Helpers](../core-concepts/facades-and-helpers.md) — the pattern `create:facade` scaffolds, binding at boot, and the two facade lifetimes (`--request-scoped` selects the per-request family).
- [Key management](./key-management.md) — the other scaffolding-adjacent commands a fresh app needs.
- [Serve and production](./serve-and-production.md#the-two-dispatch-tiers) — why generators run without booting your app.
- [Schema files and validation — `create:table`](../database/query-builder/schema-files-and-validation.md#createtable) — where table declarations live, what the generated file declares, and the check its next steps point to.
- [Exception handling — the default handler](./exception-handling.md#the-default-handler) — how a refused run renders, and its exit code.
