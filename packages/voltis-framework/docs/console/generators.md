# Generators

The `create:*` commands scaffold userland files into the conventional [module structure](../architecture/module-structure.md). Each renders a stub, refuses to overwrite silently, and prints the path it wrote — then, when the new file needs a first run or some wiring, what to do next.

```bash
bun voltis create:command SyncCalendar --module=Calendar
bun voltis create:controller LinkController -m Links
bun voltis create:facade Cart -m Billing --helper
bun voltis create:facade Visit -m Calendar --request-scoped --helper
bun voltis create:middleware RateLimit -m Api
bun voltis create:request StoreLinkRequest -m Links
bun voltis create:table CalendarEvents -m Calendar
bun voltis create:repository CalendarEvent -m Calendar --table=CalendarEvents --aggregate
bun voltis create:resource CalendarEvent -m Calendar --table=CalendarEvents
```

## The shared surface

Every generator accepts:

| Input | Meaning |
| --- | --- |
| `name` (argument) | The class name, in any separator style: `SyncCalendar`, `sync-calendar`, `sync_calendar` and `syncCalendar` all derive the same class. Each word's first letter is upper-cased and the rest is kept as written, so `SYNC_CALENDAR` derives `SYNCCALENDAR…` ([A name that cannot become a class](#a-name-that-cannot-become-a-class)). The artefact suffix is appended when missing and never doubled: `SyncCalendar` and `SyncCalendarCommand` both produce `SyncCalendarCommand`. A name that is only the artefact word (`command`, `Middleware`) is rejected — nothing would remain once the suffix is applied, so name the thing itself. `create:table` takes the table's name instead. |
| `--module`, `-m` | The target module. When omitted in an interactive run, the generator scans `modules/` and asks; with a single module it targets it automatically; non-interactive runs must pass it explicitly. |
| `--force` | Overwrite an existing file. Without it, an existing target fails loudly and the file is untouched. |

The framework's generators run on the bootless tier — they need a Voltis app root (fails loudly outside one), but no config, `.env`, or boot.

## What each command writes

| Command | Target | Notes |
| --- | --- | --- |
| `create:command` | `modules/<Module>/Interface/Commands/<Name>Command.ts` | Also accepts `--shared` to target `shared/Interface/Commands/` instead. The generated signature name is `<module>:<kebab-name>` (`calendar:sync-calendar`), or just `<kebab-name>` for shared commands. |
| `create:controller` | `modules/<Module>/Interface/Controllers/<Name>Controller.ts` | Mirrors the documented controller pattern, `bindController` included. |
| `create:facade` | `modules/<Module>/Interface/Facades/<Name>.ts` | A slot-backed static facade with a **plain** class name (`Cart`, never `CartFacade` — the empty suffix is deliberate). Accepts `--shared` for `shared/Interface/Facades/`, `--helper` to co-export the camelCase helper twin, and `--request-scoped` to emit the per-request family (a recipe-bound facade resolving through the request scope) instead of the singleton one. See [Facades & Helpers](../core-concepts/facades-and-helpers.md). |
| `create:middleware` | `modules/<Module>/Interface/Middleware/<Name>Middleware.ts` | The standard middleware shape. |
| `create:request` | `modules/<Module>/Interface/Requests/<Name>Request.ts` | Extends `RequestValidation` with an example `v.schema`. |
| `create:table` | `modules/<Module>/Infrastructure/Persistence/Schema/<Name>Table.ts` | A `table()` declaration exporting a camelCase reference over the snake-cased table name, with an `idPrimaryKey()` and `timestamps()` under the table's `timestamps: true` option; `--uuid` swaps in `uuidPrimaryKey()`, `--shared` targets `shared/Infrastructure/Persistence/Schema/`. Its `name` is the table's: `CalendarEvents` and `calendar-events` both declare `'calendar_events'` and export `calendarEvents`, and a leading acronym is lowered as one word (`HTTPLog` exports `httpLog` over `'http_log'`). A name whose export would be a reserved word, or one of the identifiers the file imports (`table`, `idPrimaryKey`, `uuidPrimaryKey`, `timestamps`), is refused. See [Schema files](../database/schema/schema-files.md#createtable). |
| `create:repository` | `modules/<Module>/Infrastructure/Persistence/<Name>Repository.ts` | A table repository over the app's shared `TableRepository` base; `--table` (`-t`) names the table it persists ([The `--table` option](#the---table-option)). Without `--table` the file names a placeholder `table` under a TODO to import it, and does not compile until that is done. `--shared` targets `shared/Infrastructure/Persistence/`. The names `TableRepository` and `AggregateRepository` are refused, since the class would shadow the shared base it extends. A comment in the file gives the two steps that turn it into an aggregate repository. `--aggregate` writes one from the start, over the shared `AggregateRepository`: it maps rows to the root named after the repository (`CalendarEventRepository` maps `CalendarEvent`, imported from the module's `Domain/Entities/`), with `toDomain()` and `toRow()` methods that throw `Error('Not yet implemented.')` under TODOs saying what each returns, and a comment on declaring the parts the root owns. It cannot be combined with `--shared`, since an aggregate always belongs to a module ([Module structure — aggregates belong to a module](../architecture/module-structure.md#aggregates-belong-to-a-module)), and handlers reach an aggregate repository through its contract in the module's `Application/Contracts/`, which the next steps lead to ([Module structure — contracts belong to the Application layer](../architecture/module-structure.md#contracts-belong-to-the-application-layer)). See [Aggregate repositories](../database/orm/aggregate-repositories.md) for what the file becomes. |
| `create:resource` | `modules/<Module>/Interface/Resources/<Name>Resource.ts` | An API resource extending `Resource` from `voltis/http`, whose `toJson()` names the fields a response carries, left as a TODO. With `--table` (`-t`), its input is the table's row — `type CalendarEventRow = InferRow<typeof calendarEvents>` ([The `--table` option](#the---table-option)); without, it is a placeholder alias over `object` named after the resource (`type CalendarEvent = object`), which a TODO says to replace with the type it shapes: a DTO, a domain object or a row. A resource belongs to a module, like a controller, so there is no `--shared`. A name whose input alias would be `Resource` or `InferRow` (`resource-resource` or `infer-row` without `--table`, `infer` with it) is refused. |

A module itself, and the files of its Application and Domain layers — actions and queries with their handlers, contracts, read models, DTOs, entities, value objects, domain services, exceptions and application services — have no generator yet (*Not yet implemented*): write them by hand, in the folders [Module structure](../architecture/module-structure.md) gives them. [Building a module](../database/orm/building-a-module.md) writes each in turn, from the module's entry file to its service provider, and [The domain model](../core-concepts/domain-model.md) and [The application layer](../core-concepts/application-layer.md) show each kind of class.

Event, listener, subscriber and publisher files have no generator yet either: write them by hand, as [Events](../events/index.md) shows.

Job and mail files have none either: `create:job` and `create:mail` are *Not yet implemented*, so write a job class by hand in the module's `Application/Jobs/`, as [Jobs](../queue/jobs.md) shows, and a mail class in its `Application/Mail/`, as [Mail classes](../mail/mail-classes.md) shows.

A successful run prints `<Label> created: <path>` — `Command created: modules/Calendar/Interface/Commands/SyncCalendarCommand.ts` — and then what to do next, where there is something:

- `create:command` prints the command that runs the new command, under `Next, run:`.
- `create:controller`, `create:facade`, `create:table`, `create:repository` and `create:resource` print instructions under `Next steps:`:
  - the controller: register a route for it;
  - the facade: replace its service alias and bind it;
  - the table: declare its columns, import the declaration where it is queried, and check it with `schema:validate`;
  - the repository: inject it where its rows are read or written, and stage changes for `this.commit()` to write — after importing the table, without `--table`, or with it, after running the printed `create:table` command while the declaration is missing. With `--aggregate`, creating the root while its file is missing and writing the mapping come first, and handlers reach the repository through its contract instead of the class: declaring the contract in the module's `Application/Contracts/` while its file is missing, binding it in the module's service provider, and injecting it;
  - the resource: name its fields in `toJson()`, and return it from a controller with `make()` or `collection()` — after replacing its placeholder alias, without `--table`, or with it, after running the printed `create:table` command while the declaration is missing.
- `create:middleware` and `create:request` print the path alone.

A declaration, a root or a contract is found only when its directory lists its file under exactly the name the command gives it, a name that keeps the casing it was given after each word's first letter. A file whose name differs only in case does not count as it, even on a disk that matches names case-insensitively, as macOS's does by default. Where the command would import that file or point to it, a run that finds only such a file is refused before anything is written ([When a generator refuses](#when-a-generator-refuses)), rather than imported and given a step that creates it. Beside an `Order.ts`, `create:repository ORDER --aggregate` maps the root `ORDER`, in `ORDER.ts`, so it is refused, and `create:repository Order --aggregate` maps the root that is there.

A generated command is live immediately — discovery picks it up on the next `voltis` invocation, no registration:

```bash
$ bun voltis create:command Demo --module=Calendar
$ bun voltis calendar:demo
```

### The `--table` option

`create:repository` and `create:resource` take `--table` (`-t`): the table the file persists or shapes, named as `create:table` was given it — `--table=calendar-events`, `--table=calendar_events` and `--table=CalendarEvents` all name the `CalendarEventsTable.ts` declaration. The value is named by the rule the `name` argument follows ([The shared surface](#the-shared-surface)), so each word keeps the casing it is given after its first letter: `--table=posts` and `--table=Posts` name `PostsTable.ts`, while `--table=POSTS` names `POSTSTable.ts`.

- **It imports the declaration `create:table` writes.** `--table=calendar-events` imports `calendarEvents` from `Infrastructure/Persistence/Schema/CalendarEventsTable`, so the file compiles once that declaration exists — and, with `--aggregate`, once the root it imports from the module's `Domain/Entities/` exists too.
- **From the module's own `Schema/`, or the shared tree's.** A module imports its own declaration of the table. When only `shared/Infrastructure/Persistence/Schema/` holds the declaration's file — a table no single module owns — the module imports that one instead, rather than declaring the table a second time. A shared target only ever imports from the shared tree.
- **A missing declaration gets a step.** While no file of exactly the declaration's name exists, and none of another casing either (below), the next steps lead with the `create:table` command that writes it: `bun voltis create:table CalendarEvents -m Calendar`, or `--shared`. The table is named as its file will carry it (`CalendarEvents`, `HTTPLog`), whatever spelling `--table` was given, and a module name a shell would split is single-quoted.
- **A value cased otherwise than an existing declaration is refused.** With `PostsTable.ts` in the module, `--table=POSTS` names `POSTSTable.ts`, a file that is not there. A disk that matches names case-insensitively finds `PostsTable.ts` for it, a case-sensitive one does not, and the import breaks there. The `create:table` step that would make the missing file is no remedy: on the first kind of disk it refuses with `GeneratorTargetExistsError`, whose `--force` would write over `PostsTable.ts`, and on the second it adds a second file, and two spellings that differ only in case can declare one table — `POSTSTable.ts` would export `posts` over `'posts'`, as `PostsTable.ts` does, and `schema:validate` reports the pair as a `duplicate-table` ([Validating schemas — Table and enum findings](../database/schema/validating-schemas.md#table-and-enum-findings)). So the run is refused before anything is written, naming the existing file and the value to pass, `--table=Posts` ([When a generator refuses](#when-a-generator-refuses)), and `--force` does not lift the refusal.
- **It looks where the import would.** The trees the declaration is imported from: the module's own `Schema/`, then the shared tree's, or the shared tree's alone for a shared target. Another module's is not looked at, and a file under exactly the name in either tree ends the search with nothing refused, whatever the other holds under another casing.
- **Refused before the module prompt**, with `InvalidGeneratorNameError`: a value that names no table, and one whose declaration `create:table` would refuse — see [A name that cannot become a class](#a-name-that-cannot-become-a-class).

## When a generator refuses

A refused run writes no file. The framework's generators run bootless, so the [default handler](./exception-handling.md#the-default-handler) renders every refusal: it prints the message and exits `1`. A custom generator's refusals pass through your handlers first, like any command's. Every error in the table is exported from `voltis/console`, so a handler can map one by class.

| Refused when | Error | Message |
| --- | --- | --- |
| The name cannot become a class | `InvalidGeneratorNameError` (`invalid-generator-name`) | `Cannot derive a class name from '<name>'.`, then a guidance — see [A name that cannot become a class](#a-name-that-cannot-become-a-class) |
| The target file exists and `--force` is absent | `GeneratorTargetExistsError` (`generator-target-exists`) | `'<path>' already exists. Pass --force to overwrite it.` |
| The run is outside an app root — no `package.json` or no `bootstrap/App.ts` | `NotAVoltisAppRootError` (`not-a-voltis-app-root`) | `'<path>' does not look like a Voltis application root (expected a package.json and a bootstrap/App.ts). Run generators from your app's root directory.` |
| `--module` names no directory under `modules/` | `CommandFailedError` (`command-failed`), from `fail()` | `Module '<name>' does not exist under modules/. Available modules: <names>.` — or, when there are none, `No modules exist yet — create the module directory first.` in place of the list |
| There is no module to target, and no `--shared` | `CommandFailedError` (`command-failed`), from `fail()` | `No modules exist under modules/ yet. Create a module directory first, or pass --shared where supported.` |
| `create:repository` only: `--aggregate` beside `--shared` | `CommandFailedError` (`command-failed`), from `fail()` | `--aggregate cannot be combined with --shared: an aggregate root lives in a module's Domain/Entities/, and the shared tree holds none. Generate the repository in the module that owns its root, with --module=<Name>.` — see [Module structure — aggregates belong to a module](../architecture/module-structure.md#aggregates-belong-to-a-module) |
| Several modules, no `--module`, and a non-interactive run | `NonInteractivePromptError` (`non-interactive-prompt`) | `Cannot prompt for '--module' while running non-interactively. Provide the value explicitly, or remove --no-interaction / run in a TTY.` — see [Prompts](./prompts.md#non-interactive-runs-never-hang) |
| A `{{ token }}` in the stub has no value | `StubRenderingError` (`stub-rendering-failed`) | `Stub rendering is missing values for: <tokens>. Every {{ token }} in a stub template must have a matching token entry.` |
| The target resolves outside `modules/` or `shared/` | `GeneratorPathEscapeError` (`generator-path-escape`) | `Refusing to generate '<path>' — it resolves outside '<directory>'. Generated artefacts must stay inside the application tree they target.` |
| `create:repository` and `create:resource` only: the `--table` declaration is there only under another casing (`PostsTable.ts` for `--table=POSTS`) | `CommandFailedError` (`command-failed`) | `A declaration already exists as '<path>', but --table=<Name> names <Name>Table.ts, a different file on a case-sensitive disk.`, then `Pass --table=<Existing> to import the existing declaration.` |
| `create:repository --aggregate` only: the root is there only under another casing (`Order.ts` for `ORDER`) | `CommandFailedError` (`command-failed`) | `A root already exists as '<path>', but <Name>Repository maps the root <Name>, in <Name>.ts, a different file on a case-sensitive disk.`, then `Name the repository <Existing> to map the existing root.` |
| `create:repository --aggregate` only: the contract is there only under another casing (`OrderRepositoryInterface.ts` for `ORDER`) | `CommandFailedError` (`command-failed`) | `A contract already exists as '<path>', but <Name>Repository has the contract <Name>RepositoryInterface, in <Name>RepositoryInterface.ts, a different file on a case-sensitive disk.`, then `Name the repository <Existing> to use the existing contract.` |

`StubRenderingError` and `GeneratorPathEscapeError` never fire for the framework's generators. Only a [custom generator](#writing-your-own-generator) can reach them: its stub and `stubTokens()` can disagree, and its `targetDirectory()` or `deriveClassName()` can aim outside the app.

The casing refusals are checked once the target module is known, the declaration first, then the root, then the contract, and each names the existing file by its path from the app root. `<Existing>` is that file's name without the artefact's fixed part: `Posts` for `PostsTable.ts`, `Order` for `Order.ts` and for `OrderRepositoryInterface.ts`. The closing sentence is left out when no value names the file — its name starts with a lower-case letter, or ends in the fixed part (`Table`, `RepositoryInterface`) cased otherwise — since the name rule would derive another file from the value it offered.

### A name that cannot become a class

To derive a class name, every character other than an ASCII letter or digit separates words, then each word's first letter is upper-cased and the words are joined — `send_emails`, `send emails!` and `sendEmails` all derive `SendEmails`. `InvalidGeneratorNameError` refuses a name when the result is not an identifier, or when nothing but the artefact word is left. Its message is `Cannot derive a class name from '<name>'.`, followed by one guidance per cause; for a `--table` cause, `<name>` is the `--table` value:

| Cause | Guidance |
| --- | --- |
| Nothing is left, or the result starts with a digit (`!!!`, `🙂`, `2fast`) | `Use letters, digits, dashes, or underscores, starting with a letter (e.g. 'SendEmails' or 'send-emails').` |
| The name is only the artefact word (`command`, `Middleware`) | `'<name>' names only the artefact type — nothing remains once the '<Suffix>' suffix is applied. Name the thing itself (e.g. 'SyncOrders' becomes SyncOrders<Suffix>).` |
| `create:table` only: the export would be a reserved word or one of the file's own imports (`class`, `NULL`, `timestamps`) | `'<name>' would export the declaration as '<const>', which is a reserved word or one of the identifiers the generated file imports. Name the table itself (e.g. 'Classes' or 'ClassRooms').` |
| `create:repository` only: the class would be a shared repository base (`TableRepository`, `aggregate`) | `'<name>' would name the class <Class>, a base every repository extends. Name the repository after what it persists (e.g. 'Tag' becomes TagRepository).` |
| `create:repository --aggregate` only: the root would collide with one of the file's imports (`infer-row`) | `With --aggregate it would map the root <Root>, a name the generated file already imports. Name the repository after the root it maps (e.g. 'Order' becomes OrderRepository over Order).` |
| `create:resource` only: the input alias would be `Resource` or `InferRow` (`resource-resource` or `infer-row` without it, `infer` with it) | `The resource's input would be named <Type>, a name the generated file already imports. Name the resource after what it shapes (e.g. 'CalendarEvent' becomes CalendarEventResource).` |
| `create:repository` and `create:resource`: `--table` names no table (`2fast`, `table`) | `--table takes the name of one table as create:table was given it: letters, digits, dashes or underscores, starting with a letter, and more than the word 'table' itself (e.g. --table=tags or --table=calendar-events).` |
| `create:repository` and `create:resource`: `--table` names a table `create:table` would refuse (`class`, `NULL`) | `--table '<name>' names a table create:table would refuse: its declaration would export '<const>', a reserved word or an identifier its file imports.` |

The class is exported from `voltis/console`, so a custom generator's own name rules throw it with a guidance of their own — see [the worked example](#a-worked-example).

## Writing your own generator

`Generator` (exported from `voltis/console`) is the abstract base the `create:*` commands share. A custom generator is a userland command like any other: an exported class in `Interface/Commands/` with a static `signature`, found by [discovery](./commands.md#where-commands-live--auto-discovery). It therefore runs on the application tier and boots your app first, where the framework's own generators run bootless. Give it a name in your app's own namespace, clear of the framework's `create:*` commands.

### What the base does

`handle()` belongs to the base, and runs the same steps for every generator:

1. Checks the working directory is a Voltis app root.
2. Derives the class name from the `name` argument, through `deriveClassName()`, then refuses any option value the stub cannot be written from, through `assertUsableOptions()` — both before a module is resolved, so a bad value never waits behind the module prompt.
3. Resolves the target: the shared tree with `--shared` where supported, otherwise `--module`, the only module, or a prompt. It then refuses a target the stub cannot be written for, through `assertUsableTarget()`, before the stub is rendered or anything is written.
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
| `stubTokens(className, targetModuleName, rawInputValues)` | `{ className }` | add template tokens — spread `super.stubTokens(...)` into the result |
| `assertUsableOptions(className, rawInputValues)` | accepts every value | refuse, by throwing, an option value the stub cannot be written from, alone or beside the class name — `create:repository` and `create:resource` refuse a `--table` value this way, `create:repository` also `--aggregate` beside `--shared` or over a root its file imports, and `create:resource` an input alias its file imports |
| `assertUsableTarget(className, targetModuleName, rawInputValues)` | accepts every target | refuse, by throwing, a target the stub cannot be written for, once the target module is known (`null` is the shared tree) — `create:repository` and `create:resource` refuse a declaration, root or contract that is there only under another casing than the run names it |
| `supportsSharedTarget()` | `false` | accept `--shared` |
| `nextSteps(className, targetModuleName, rawInputValues)` | no steps | list what to do once the file is written |
| `nextStepsLead()` | `Next, run:` | lead instructions rather than shell commands — `create:controller`, `create:facade`, `create:table`, `create:repository` and `create:resource` return `Next steps:` |
| `deriveClassName(rawName)` | the [name rules](#a-name-that-cannot-become-a-class) | add a rule of the generator's own: call `super.deriveClassName(rawName)` first, then throw `InvalidGeneratorNameError` with a `guidance` — `create:table` refuses reserved export names this way, and `create:repository` the shared bases' names |

These helpers serve stubs:

- `deriveKebabName(className)`, protected, suggests a CLI name: `SendEmailsCommand` becomes `send-emails`.
- `Generator.classNameFrom(rawName, suffix)`, public, applies the [name rules](#a-name-that-cannot-become-a-class) under another suffix, for naming a second artefact — `--table` names a declaration's file with the `Table` suffix, as `create:table` does.
- `Generator.escapeForSingleQuotedLiteral(rawValue)`, protected, escapes backslashes, single quotes and line breaks, for a value read from disk that a stub writes inside a single-quoted literal — a module directory's name is not guaranteed to be quotable.

`stubTemplate()`, `assertUsableOptions()`, `assertUsableTarget()`, `stubTokens()` and `nextSteps()` receive the parsed input values, typed `ParsedArgumentValues` (`import type { ParsedArgumentValues } from 'voltis/console'`). A generator whose stub, tokens or steps vary by option reads them there; one without options omits the parameter. A `{{ token }}` in the stub with no value in `stubTokens()` fails the run with `StubRenderingError` rather than writing a broken file.

### A worked example

A generator for the domain exceptions a module raises. The stub extends `DomainException`, so the one name the base would accept but the stub cannot use is `Domain` — the class would shadow its own base — and the generator refuses it the way `create:table` refuses a reserved export. Its steps are instructions, so it leads them with `Next steps:`.

```ts
// shared/Interface/Commands/DomainExceptionCreateCommand.ts
import { defineSignature, Generator, InvalidGeneratorNameError } from 'voltis/console';

const domainExceptionStub = `import { DomainException } from 'voltis/exceptions';

export class {{ className }} extends DomainException
{
    public static override readonly displayName: string = '{{ className }}';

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
- [Schema files — `create:table`](../database/schema/schema-files.md#createtable) — where table declarations live, what the generated file declares, and the check its next steps point to.
- [Exception handling — the default handler](./exception-handling.md#the-default-handler) — how a refused run renders, and its exit code.
- [Table repositories](../database/orm/table-repositories.md) — the tier-1 repository `create:repository` writes, and how it reads and stages rows.
- [Aggregate repositories](../database/orm/aggregate-repositories.md) — what `--aggregate`'s file becomes: `toDomain()`, `toRow()`, owned parts and the contract.
- [Resources](../core-concepts/http/resources.md) — the `Resource` base `create:resource` extends, and returning one from a controller.
- [Module structure](../architecture/module-structure.md) — the layers each generated file lands in, and where a contract is bound.
- [Jobs](../queue/jobs.md) — writing a job class by hand, until `create:job` exists.
- [Building a module](../database/orm/building-a-module.md) — writing a module's files by hand where no generator exists yet, from its entry file to its handlers, read model and contract.
