# Input and validation

`handle()` receives an `Input` — the typed view over the command's parsed argv, the console sibling of the HTTP request object.

## Reading input

```ts
public async handle(input: Input<typeof SendEmailsCommand.signature>): Promise<number>
{
    const user = input.argument('user');        // string — typed from the signature
    const queue = input.option('queue');        // string — it declared a default
    const dryRun = input.option('dry-run');     // boolean — declared with .flag()

    const everything = input.raw();             // every parsed value, flat
    const positional = input.arguments();       // only the declared arguments
    const named = input.options();              // only the declared options/flags
}
```

Typing `Input<typeof X.signature>` gives each read its exact per-field type (see the [table in Signatures](./signatures.md#the-types-ride-along)). A bare `Input` parameter also works — reads then return the widened parse-value types.

Argv values arrive as the parser shaped them: `string` for arguments and valued options, `readonly string[]` for arrays, `boolean` for flags. Deeper typing — numbers, ranges, enums — is validation's job.

## CommandValidation

`CommandValidation` runs the [validation engine](../validation/index.md) over parsed command input — the console counterpart of `RequestValidation`, built on the same schema language:

```ts
import { CommandValidation } from 'voltis/console';
import { v } from 'voltis/validation';

export class AuditLedgerValidation extends CommandValidation
{
    public schema()
    {
        return v.schema({
            year: v.number().integer().min(2000),
        });
    }
}
```

`schema()`, `messages()`, `attributes()`, and `prepare()` all work exactly as they do on `RequestValidation` — see [Form Requests](../validation/form-requests.md); both classes share one base.

### Declared validation — validated before `handle()` runs

Declare the class on the command and it is enforced automatically:

```ts
export class AuditLedgerCommand extends ConsoleCommand
{
    public static readonly signature = defineSignature('ledger:audit').argument('year');
    public static override readonly validation = AuditLedgerValidation;

    public async handle(input: Input<typeof AuditLedgerCommand.signature>): Promise<number>
    {
        // input is already validated — a failure never reaches this line.
    }
}
```

A failing run throws `ValidationException`, which the default handler renders as styled per-field errors with exit code `2`:

```
Invalid input:
  year: Must be at least 2000.
```

### Validating explicitly

Inside `handle()`, `input.validate(...)` returns the typed, coerced payload — mirroring `request.validate(...)`:

```ts
const data = await input.validate(AuditLedgerValidation);
// data.year is number — typed from the schema, no casts
```

The run is **memoised for the class last validated**: when the command also declares `static validation`, the explicit call for that class reuses the pre-`handle()` run rather than validating twice. Validating another class in between replaces the memo.

For typing helpers, `InferValidation<AuditLedgerValidation>` (from `voltis/validation`) names the validated payload type.

### Database rules in a command

The [database rules](../validation/database-rules.md) check a command's arguments exactly as they check a form request's fields. The argument is coerced first (`"7"` → `7`), so `v.number().exists(teams.id)` checks the number:

```ts
// Illustrative — assumes the users and teams tables from Declaring tables
import { CommandValidation } from 'voltis/console';
import { v } from 'voltis/validation';

export class AssignTeamValidation extends CommandValidation
{
    public schema()
    {
        return v.schema({
            email: v.string().bail().email().exists(users.email),
            team: v.number().bail().integer().exists(teams.id),
        });
    }
}
```

A failed check is a validation failure like any other, rendered with exit code `2`. The memo covers the checks too: a second `input.validate(AssignTeamValidation)` reuses the first run and queries nothing, unless another validation class was validated in between. The checks reach the database through `db()`, which a userland command can always use: it runs on the [application tier](./serve-and-production.md#the-two-dispatch-tiers), after the application boots.

### Services in a validation class

A `CommandValidation` subclass takes no constructor dependencies, like a `RequestValidation` subclass: the console builds the class with a bare `new`, not through the container, so a constructor parameter would receive `undefined`.

- **A check on an argument that needs a service** is a [custom rule](../validation/custom-rules.md). The container builds a rule class, so its constructor can take any service, and while the command runs in its scope a request-scoped one is the command's own instance.
- **Reshaping the input with a service in `prepare()`** works as it does in a form request: see [Using services in a request class](../validation/form-requests.md#using-services-in-a-request-class).
- **Everything else that needs a service** belongs in the command itself, whose constructor resolves through the container (see [Dependency injection](./commands.md#dependency-injection)).

## Coercion — strings in, types out

Argv is stringly: `--year 2024` arrives as `"2024"`. Before validation, values are nudged toward what the schema expects:

- `v.number()` fields: numeric strings coerce (`"2024"` → `2024`).
- `v.boolean()` fields: boolean literals coerce (`"true"`, `"false"`, `"1"`, `"0"`).
- Array fields coerce per item.

Coercion is **non-fixing**: a string that does not parse cleanly (`"20x4"` for a number) passes through unchanged so the field's own type check rejects it with its real error message — coercion can never make invalid input pass.

Command input is flat by nature — argv has no nested objects — so schemas for commands use top-level fields only.

---

## Related

- [Signatures](./signatures.md) — where the field names and their parse-level types come from.
- [Form Requests](../validation/form-requests.md) — the shared `schema()` / `messages()` / `attributes()` / `prepare()` contract in full.
- [Schemas and fields](../validation/schemas-and-fields.md) — every field type and rule available inside `schema()`.
- [Database rules](../validation/database-rules.md) — `.unique()` and `.exists()`, checked against a table column in a command as in a request.
- [Custom rules](../validation/custom-rules.md) — a check of your own, whose rule class takes services through its constructor.
- [Prompts](./prompts.md#auto-prompting-for-missing-arguments) — interactive answers are validated inline against the same declared class.
- [Exception handling](./exception-handling.md) — how `ValidationException` becomes exit code `2`.
