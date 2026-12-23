# Output

Every piece of console output flows through `ConsoleIo` — available as `this.io` in every command, and injectable into `handle()` by declaring a `ConsoleIo` parameter.

## Write verbs

```ts
this.io.line('Plain text');
this.io.info('Something informative');
this.io.comment('Muted, secondary detail');
this.io.question('Cyan prompt-style text');
this.io.success('Done — with a leading tick glyph');
this.io.warn('Heads up');                      // stderr
this.io.error('Something failed');             // stderr — always emits
this.io.alert('CRITICAL NOTICE');               // stderr block — always emits
this.io.newline();                              // blank line(s): newline(2)
```

`line`, `info`, `comment`, `question`, and `success` write to **stdout**; `warn`, `error`, and `alert` write to **stderr** — piping a command's stdout keeps its results clean of diagnostics.

`commandHint` renders copy-paste-ready shell commands set off from the surrounding output — the "next, run:" pattern the generators finish with:

```ts
this.io.commandHint('bun voltis calendar:sync');
this.io.commandHint(['cp .env.example .env', 'bun voltis key:generate'], { lead: 'First-run setup:' });
```

## Echoing untrusted input

Anything a command echoes that it did not author — argv values, prompt answers, lines read from a file — can carry terminal escape sequences. Interpolated raw into a write verb, a crafted value can recolour output, retitle the window, or spoof extra lines. `io.sanitise()` strips every control character (C0, DEL, and C1 — the ANSI/CSI/OSC introducers) so the value is safe to embed in any message:

```ts
this.io.error(`No user named "${this.io.sanitise(providedName)}" exists.`);
```

Only the escape introducers are removed — a sequence remainder such as `[31m` stays visible as plain text, so the echo still shows what was actually passed. Printable Unicode (accents, emoji, RTL text) passes through untouched.

Sanitise the untrusted **value**, never your whole styled message: the write verbs apply their own palette styling after interpolation, so framework styling is unaffected either way. The framework already defangs its own echoes the same way — unknown command names, argv parse issues, and everything the [default exception handler](./exception-handling.md#the-default-handler) renders (there with newlines and tabs preserved, so genuine multi-line messages survive intact).

## Verbosity and quiet

Every run has a verbosity level, resolved from the [global flags](./configuration.md#global-flags):

| Flag | Level | Meaning |
| --- | --- | --- |
| `--quiet` / `-q` | `Verbosity.Quiet` | errors and alerts only |
| *(none)* | `Verbosity.Normal` | the default |
| `-v` | `Verbosity.Verbose` | extra progress detail |
| `-vv` | `Verbosity.VeryVerbose` | deep diagnostic detail |
| `-vvv` | `Verbosity.Debug` | everything, including debug lines |

Each level includes everything below it. Under `--quiet`, every verb is suppressed **except** `error` and `alert` — quiet silences noise, never failures.

To make your own command respect the level, gate individual lines with `WriteOptions.verbosity` — the line emits only at that level and above. `Verbosity` is exported from `voltis/console`:

```ts
// Illustrative — inside a command's handle()
import { Verbosity } from 'voltis/console';

this.io.line('Resolving manifest...', { verbosity: Verbosity.Verbose });        // shown from -v
this.io.comment('Retrying the provider...', { verbosity: Verbosity.VeryVerbose }); // shown from -vv
this.io.comment('Cache key: a91f...', { verbosity: Verbosity.Debug });          // shown from -vvv
```

…or branch on the level directly:

```ts
if (this.io.isVerbose()) { /* -v and above */ }
if (this.io.isVeryVerbose()) { /* -vv and above */ }
if (this.io.isDebug()) { /* -vvv */ }
this.io.isQuiet();       // true under --quiet
this.io.verbosity;       // the Verbosity value itself
```

## Colour

Output is styled through a palette that honours the ANSI mode — `auto` (detect a TTY), `always`, or `never` — resolved from [`config/console.ts`](./configuration.md) when the command runs on the booted application (`auto` otherwise) and overridable per run with `--ansi` / `--no-ansi`. In `auto` mode the environment is honoured too: a terminal with the [`NO_COLOR` convention](https://github.com/jcs/no_color) set (any non-empty value) or one that cannot render colour (`TERM=dumb`) gets plain output, exactly as if `--no-ansi` had been passed. The explicit `--ansi` flag and a configured `always` outrank that veto. For custom styling, the palette itself is exposed:

```ts
this.io.line(this.io.styles.success('manually styled'));
this.io.ansiEnabled;     // whether styling is active this run
```

With colour off — which in `auto` mode includes piped output — every verb degrades to plain text, with no stray escape codes. A forced `--ansi` or `always` keeps them, piped or not.

## Tables and boxes

Rendered with width-aware alignment (ANSI codes, emoji, and CJK wide glyphs all measure correctly):

```ts
this.io.table(
    ['Command', 'Duration'],
    [
        ['calendar:sync', '412ms'],
        ['email:send', '87ms'],
    ]
);

this.io.box('Deploy summary', [
    { label: 'Environment', value: 'production' },
    { label: 'Version', value: '1.5.0' },
]);
```

A box is kept within the terminal's width. A line too long for it, such as an error message, wraps onto the rows below, breaking at spaces, and a value's rows start under the value column. A word too long for a row, such as an address, is broken between two characters. Text is never wrapped narrower than twenty columns, so in a terminal too narrow for that the box is wider than the terminal. Written anywhere but a terminal, such as a file, a box is drawn at its content's width, since nothing there wraps a long line. A line that carries its own styling, from `this.io.styles`, is drawn whole, since a break could fall inside its escape codes.

## Spinners, progress bars, and task lists

Three animated components, all with the same degradation contract — see [Degradation](#degradation) below.

```ts
// Spinner — manual control...
const spinner = await this.io.spinner('Contacting provider');
spinner.update('Negotiating');
spinner.succeed('Connected');        // or spinner.fail(...) / spinner.stop()

// ...or wrapped around a piece of work (resolves/fails automatically, rethrows):
const result = await this.io.spin('Importing', () => this.importer.run());

// Progress bar
const bar = await this.io.progress(120, { label: 'Migrating' });
bar.advance();          // +1 (or advance(n))
bar.update(60);         // absolute
bar.finish();

// Task list — steps run in order; the first failure rethrows
await this.io.tasks([
    { title: 'Resolve target', task: async () => this.resolve() },
    { title: 'Write file', task: async () => this.write() },
    { title: 'Update cache', task: async () => this.refresh(), skip: () => this.cacheFresh() && 'cache is fresh' },
]);
```

## Degradation

The animated components are backed by wrapped libraries (`ora`, `cli-progress`, `listr2`) that are loaded lazily and never reach a production bundle. The components degrade to plain lines whenever animation is not appropriate, and the *same* fallback covers every cause:

- a non-TTY stream (CI pipes get clean lines, never redraw codes),
- `--no-ansi`,
- `--quiet` (task lists run silently; a failing step still reports on stderr),
- the library being absent, as it is where the app runs without its dependencies installed.

One case is deliberately **not** silent: a library that is *installed but broken* (corrupted install, import-time crash) still degrades — a cosmetic component never takes a command down — but emits a single warning naming the package and the reason, once per package per process. Silent fallback is reserved for the deliberate-absence case.

## The banner

`io.banner()` renders the big-letter framework banner shown on bare `voltis` / `voltis list`. It is suppressed under `--quiet` and skipped entirely when the lazily-loaded `figlet` is unavailable — decoration never fails an invocation. [`console.banner`](./configuration.md) decides only whether the command listing shows it, on the booted application; a command that calls `io.banner()` itself always gets it.

---

## Related

- [Configuration](./configuration.md) — the `console.ansi` / `console.banner` settings and the global flags that override them per run.
- [Prompts](./prompts.md) — the interactive half of `ConsoleIo`: `ask`, `confirm`, `choice`, and friends.
- [Writing commands](./commands.md) — how `this.io` reaches the command, and injecting `ConsoleIo` into `handle()`.
- [Serve and production](./serve-and-production.md) — why the UX libraries are external in bundles, and what that means at runtime.
