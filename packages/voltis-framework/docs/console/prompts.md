# Prompts

The interactive half of `ConsoleIo`: five prompt kinds with consistent guarantees around non-interactive runs and cancellation.

## The prompt kinds

```ts
const name = await this.io.ask('Project name?', { default: 'my-app' });

const token = await this.io.secret('API token?');                    // masked input

const proceed = await this.io.confirm('Deploy to production?', { default: false });

const module = await this.io.suggest('Target module?', ['Billing', 'Calendar'], {
    default: 'Billing',
});

const queue = await this.io.choice('Which queue?', ['transactional', 'bulk'], {
    default: 'transactional',
});

const tags = await this.io.choice(
    'Apply which tags?',
    [
        { value: 'urgent', hint: 'jumps the queue' },
        { value: 'billing' },
    ],
    { multiple: true }
);
```

`choice` returns a `string` normally and a `readonly string[]` with `{ multiple: true }`. `ask` accepts a `validate` callback that returns an error message to re-ask with, or `null` to accept.

## Non-interactive runs never hang

Interactivity is off when `--no-interaction` or `--quiet` is passed, when `console.interactive` is `false` (on the booted application, which reads it), or when the streams are not real TTYs (every CI pipe). A prompt in a non-interactive run resolves without touching stdin:

- With a **declared default** → the default is returned silently.
- `confirm` without a default → `false`.
- Anything else → `NonInteractivePromptError`, telling the operator which value to pass explicitly.

The same semantics apply if the prompt library itself is unavailable (production bundles) — a prompt can never hang a pipeline waiting for input that cannot come.

## Cancellation is one path

Ctrl+C inside any prompt funnels into a single `PromptCancelledError`, which the default exception handler renders as a muted `Cancelled.` with exit code `130` (the conventional SIGINT code) and no log entry. Library cancel sentinels never leak into your code.

## Auto-prompting for missing arguments

A command can opt in to collecting missing required arguments interactively instead of failing the parse:

```ts
export class SendEmailsCommand extends ConsoleCommand
{
    public static readonly signature = defineSignature('email:send')
        .argument('user', { description: 'The user id' });

    public static override readonly promptForMissingInput = true;

    public static override readonly promptText = {
        user: 'Which user should receive the emails?',
    };
}
```

```bash
$ bun voltis email:send
Which user should receive the emails?
> _
```

The window is deliberately narrow — explicit over implicit:

- **Every** parse issue must be a missing required argument. Any other problem (an unknown option, a malformed value) renders the errors and exits `2` as usual.
- The command must opt in via `promptForMissingInput`.
- The run must be interactive — `--no-interaction`, `--quiet`, and non-TTY streams all disable it, so a CI pipe fails fast rather than hanging.

Question text resolves in priority order: the `promptText` entry, then the argument's declared `description`, then a plain `What is the <name>?`.

When the command declares a [`CommandValidation`](./input-and-validation.md#commandvalidation), each answer is checked inline against the schema (errors filtered to the answered field) and re-asked on failure — a bad answer is caught at the prompt instead of failing the whole run afterwards. Each answer re-runs the whole schema, so a [database rule](../validation/database-rules.md) on an earlier field queries again with every later answer. Prompting is UX sugar, not enforcement: the authoritative validation still runs before `handle()` exactly as if the values had been passed on the command line.

---

## Related

- [Output](./output.md) — the write-side of `ConsoleIo`, and how verbosity interacts with prompts.
- [Input and validation](./input-and-validation.md) — the declared validation class that auto-prompt checks answers against.
- [Configuration](./configuration.md) — `console.interactive` and the `--no-interaction` flag.
- [Exception handling](./exception-handling.md) — how `PromptCancelledError` and `NonInteractivePromptError` render.
