# Signatures

A command's CLI surface — its name, positional arguments, and options — is declared once with the `defineSignature` builder. The chained expression **is** the signature value; there is no `.build()` step:

```ts
import { defineSignature } from 'voltis/console';

public static readonly signature = defineSignature('email:send')
    .argument('user', { description: 'The user id' })
    .argument('channel', { default: 'smtp' })
    .array('attachments', { optional: true })
    .option('queue', { shortcut: 'Q', default: 'transactional' })
    .option('tag', { array: true, optional: true })
    .flag('force', { shortcut: 'f' });
```

The same declaration drives everything: argv parsing, `--help` rendering, the discovery manifest, auto-prompting, and the types on [`Input`](./input-and-validation.md).

## Arguments

Positional values, filled in declaration order.

```ts
.argument('user')                                  // required
.argument('channel', { default: 'smtp' })          // optional — the default fills in
.array('files')                                    // consumes every remaining positional
.array('files', { optional: true })                // ...and may be empty
```

- A **required argument may not follow an optional one** — positional parsing could not tell which value belongs to which. The builder rejects the shape at declaration time and tells you to add a default or reorder.
- **The array argument must be declared last, and at most once** — it consumes every remaining positional value.
- A **required array may not follow an optional argument** either; the error suggests the two shapes that work (`{ optional: true }` on the array, or making the preceding argument required).

## Options and flags

Named values, accepted anywhere in argv:

```ts
.option('queue')                                   // --queue <value>, may be absent
.option('queue', { default: 'transactional' })     // absent → the default
.option('queue', { optional: false })              // must be passed
.option('tag', { array: true })                    // repeatable: --tag a --tag b, at least once
.option('tag', { array: true, optional: true })    // repeatable, may be absent → []
.flag('force')                                     // boolean: present → true
```

Every valued option accepts four spellings — and only these four:

```bash
--queue redis      --queue=redis      -Q redis      -Q=redis
```

A smushed short option (`-Qredis`) is always a parse error (exit `2`) with a suggestion of the `=` form. Values are whole argv tokens, never re-split — shell-quote a value containing spaces (`--name "Luke James Embrey"` or `--name="Luke James Embrey"`) and it arrives byte-for-byte. Everything after a bare `--` is treated as positional values verbatim, so leading-dash values can be passed literally.

### Shortcuts

```ts
.option('queue', { shortcut: 'Q' })
```

- Exactly **one character**, counted in UTF-16 code units, so an emoji, which takes two, is refused.
- Must not collide with another shortcut in the same signature, or with a reserved global shortcut (`-h`, `-q`, `-n`, `-v`, `-V`).
- Scoped per command — two different commands may both use `-f`.

## Naming rules

The builder fails loudly at declaration time on names it will not accept:

- **Command names** are lowercase kebab-case segments joined by colons, each starting with a letter: `serve`, `key:generate`, `calendar:events:prune`. No uppercase, no underscores, no unicode — the token is typed at a shell and matched byte-exact against the manifest. (Descriptions are free text; put the emoji there.) The colon segments are a real feature, not just style — see [Command namespaces](./commands.md#command-namespaces).
- **Field names** (arguments, options, flags) are kebab-case: lowercase letters and digits separated by single dashes, starting with a letter (`user`, `dry-run`, `utf8-mode`).
- Names that collide with JavaScript object prototype members (`__proto__`, `constructor`, `prototype`) are rejected outright — field names become record keys throughout the pipeline, so these are never valid.
- Argument and option names share one namespace within a signature — parsed values map to unique keys.
- Names reserved by the [global flags](./configuration.md#global-flags) (`help`, `quiet`, `verbose`, ...) are rejected.

Every violation throws `InvalidSignatureDefinitionError` with a message naming the command, the field, and the rule.

## The types ride along

Each builder call accumulates the field's type into the signature, and `Input<typeof X.signature>` indexes them — so reads are precisely typed with no casts:

| Declaration | `input.argument(...)` / `input.option(...)` type |
| --- | --- |
| `.argument('user')` | `string` |
| `.argument('channel', { default: 'smtp' })` | `string` |
| `.array('files')` | `readonly string[]` |
| `.option('queue')` | `string \| undefined` |
| `.option('queue', { default: '...' })` or `{ optional: false }` | `string` |
| `.option('tag', { array: true })` | `readonly string[]` |
| `.flag('force')` | `boolean` |

## Literal declarations only

Discovery reads `static signature` chains from the source AST without executing your code, so every value in the chain must be a literal:

```ts
// ✅ GOOD — literal name, literal options
public static readonly signature = defineSignature('email:send')
    .option('queue', { default: 'transactional' });

// ❌ BAD — computed values fail the manifest compile, naming this file and class
public static readonly signature = defineSignature(commandNameFromConfig)
    .option('queue', { default: `${prefix}-queue` });
```

The same rule covers the optional metadata statics: `static description` must be a literal string and `static promptForMissingInput` a literal `true` / `false` — or omitted entirely. A computed value fails the manifest compile rather than silently recording the default (a vanished description, prompting quietly switched off).

The extractor replays the chain through the real builder, so every rule on this page is enforced identically whether the class is loaded at runtime or only ever seen by the scanner.

---

## Related

- [Writing commands](./commands.md) — where the signature lives and how `handle()` consumes it.
- [Input and validation](./input-and-validation.md) — the typed `Input` reads, and schema validation over the parsed values.
- [Prompts](./prompts.md) — how missing required arguments can be collected interactively.
- [Configuration](./configuration.md#global-flags) — the framework-owned global flags every signature implicitly excludes.
