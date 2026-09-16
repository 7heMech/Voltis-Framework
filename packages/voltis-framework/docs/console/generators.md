# Generators

The `create:*` commands scaffold userland files into the conventional [module structure](../core-concepts/modules.md). Each renders a stub, refuses to overwrite silently, and finishes with the exact next command to run.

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
| `name` (argument) | The class name — accepted in any casing (`SyncCalendar`, `sync-calendar`, `syncCalendar` all derive the same class). The artefact suffix is appended when missing and never doubled: `SyncCalendar` and `SyncCalendarCommand` both produce `SyncCalendarCommand`. A name that is only the artefact word (`command`, `Middleware`) is rejected — nothing would remain once the suffix is applied, so name the thing itself. |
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
| `create:table` | `modules/<Module>/Infrastructure/Persistence/Schema/<Name>Table.ts` | A `table()` declaration exporting a camelCase reference over the snake-cased table name, with an `idPrimaryKey()` and `timestamps()`; `--uuid` swaps in `uuidPrimaryKey()`, `--shared` targets `shared/Infrastructure/Persistence/Schema/`. The one generator that targets a layer other than `Interface/` — see [Schema files and validation](../database/query-builder/schema-files-and-validation.md). |

A generated command is live immediately — discovery picks it up on the next `voltis` invocation, no registration:

```bash
$ bun voltis create:command Demo --module=Calendar
$ bun voltis calendar:demo
```

## Writing your own generator

`Generator` (exported from `voltis/console`) is the abstract base the `create:*` commands share: a three-step pipeline (resolve target and check collisions → create directories → render and write) with the module prompting, name derivation, and `--force` semantics built in. A custom generator supplies the specifics:

```ts
// Illustrative — the four abstract members a subclass provides.
protected artefactLabel(): string;      // 'Command' — used in output
protected classNameSuffix(): string;    // 'Command' — appended/never doubled
protected targetDirectory(): readonly string[]; // ['Interface', 'Commands'] — the directory under the module root
protected stubTemplate(rawValues: ParsedArgumentValues): string;  // the template text with {{ tokens }} — flag-driven variants read rawValues; generators without such flags omit the parameter
```

Optional overrides: `stubTokens()` to add template tokens, `supportsSharedTarget()` to allow `--shared`, and `nextSteps()` to shape the closing hint. Stub templates use `{{ token }}` placeholders; an unknown token in a template fails rendering loudly rather than writing a broken file.

---

## Related

- [Writing commands](./commands.md) — what the generated command contains and how it is discovered.
- [Facades & Helpers](../core-concepts/facades-and-helpers.md) — the pattern `create:facade` scaffolds, binding at boot, and the two facade lifetimes (`--request-scoped` selects the per-request family).
- [Key management](./key-management.md) — the other scaffolding-adjacent commands a fresh app needs.
- [Serve and production](./serve-and-production.md#the-two-dispatch-tiers) — why generators run without booting your app.
