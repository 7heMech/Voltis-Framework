import { AnsiMode } from "#voltis/modules/Console/Io/AnsiMode";
import { BoxRenderer, type BoxLine } from "#voltis/modules/Console/Io/BoxRenderer";
import { ControlCharacterSanitiser } from "#voltis/modules/Console/Io/ControlCharacterSanitiser";
import type { OutputPreferences } from "#voltis/modules/Console/Io/OutputPreferences";
import { OutputStream } from "#voltis/modules/Console/Io/OutputStream";
import { ProgressBar, type ProgressHandle } from "#voltis/modules/Console/Io/ProgressBar";
import { Spinner, type SpinnerHandle } from "#voltis/modules/Console/Io/Spinner";
import { StylePalette } from "#voltis/modules/Console/Io/StylePalette";
import { TableRenderer, type TableRenderOptions } from "#voltis/modules/Console/Io/TableRenderer";
import { TaskList, TaskListRenderMode, type ConsoleTask } from "#voltis/modules/Console/Io/TaskList";
import { Verbosity } from "#voltis/modules/Console/Io/Verbosity";
import { VoltisBanner } from "#voltis/modules/Console/Io/VoltisBanner";
import {
    ConsolePrompter,
    type AskOptions,
    type ChoiceOption,
    type ConfirmOptions,
    type MultipleChoiceConfig,
    type SingleChoiceConfig,
} from "#voltis/modules/Console/Prompts/ConsolePrompter";

export type ConsoleIoStreams = {
    readonly stdout: NodeJS.WriteStream;
    readonly stderr: NodeJS.WriteStream;
};

export type WriteOptions = {
    /** Minimum verbosity at which this line emits (default: Normal). */
    readonly verbosity?: Verbosity;
};

export type CommandHintOptions = {
    /** Lead line above the command(s). Default: `"Next, run:"`. */
    readonly lead?: string;
};

/**
 * The command-facing IO facade — every piece of console output and
 * interaction flows through this class, never through the wrapped
 * libraries directly.
 *
 * The sync/async split is deliberate and load-bearing: plain write
 * verbs are synchronous (chalk only), while anything backed by a
 * lazily-imported library (prompts, spinners, progress, tasks, the
 * banner) is `async`. That laziness is what keeps the heavy UX
 * packages out of the HTTP production bundle — and when one of them is
 * genuinely unavailable (externalised bundle), the method degrades to
 * plain-line output or non-interactive semantics instead of crashing.
 *
 * Verbosity gating: `error` and `alert` always emit (stderr), even
 * under `--quiet`; `warn` emits at Normal and above; everything else
 * emits at Normal and above on stdout, or at the explicit minimum
 * passed via `WriteOptions.verbosity`.
 */
export class ConsoleIo
{
    public static readonly displayName: string = "ConsoleIo";

    private readonly outputStream: OutputStream;

    /** Standard output itself, read for the terminal's width each time a box is drawn, since a terminal can be resized. */
    private readonly standardOutput: NodeJS.WriteStream;

    private readonly palette: StylePalette;
    private readonly prompter: ConsolePrompter;
    private readonly boxRenderer: BoxRenderer;
    private readonly tableRenderer: TableRenderer;
    private readonly verbosityLevel: Verbosity;
    private readonly interactiveEnabled: boolean;
    private readonly ansiEnabledValue: boolean;

    public constructor(preferences: OutputPreferences, streams?: ConsoleIoStreams)
    {
        const resolvedStreams = streams ?? { stdout: process.stdout, stderr: process.stderr };

        this.verbosityLevel = preferences.verbosity;
        this.ansiEnabledValue = this.resolveAnsiEnabled(preferences.ansiMode, resolvedStreams.stdout);

        // Defensive re-gate on top of the policy-resolved flag: prompts
        // require real TTYs on both ends and never run under --quiet,
        // no matter what the caller resolved.
        this.interactiveEnabled = preferences.interactive
            && this.verbosityLevel > Verbosity.Quiet
            && process.stdin.isTTY === true
            && resolvedStreams.stdout.isTTY === true;

        this.outputStream = new OutputStream(this.verbosityLevel, resolvedStreams.stdout, resolvedStreams.stderr);
        this.standardOutput = resolvedStreams.stdout;
        this.palette = new StylePalette(this.ansiEnabledValue);
        this.prompter = new ConsolePrompter(this.interactiveEnabled, (warningText) => this.warn(warningText));
        this.boxRenderer = new BoxRenderer(this.palette);
        this.tableRenderer = new TableRenderer(this.palette);
    }

    // ── Write verbs ──────────────────────────────────────────────────

    public line(message: string, options?: WriteOptions): void
    {
        this.outputStream.toStdout(message, options?.verbosity ?? Verbosity.Normal);
    }

    public newline(count: number = 1): void
    {
        for (let lineIndex = 0; lineIndex < count; lineIndex += 1)
        {
            this.outputStream.toStdout("");
        }
    }

    public info(message: string, options?: WriteOptions): void
    {
        this.outputStream.toStdout(this.palette.info(message), options?.verbosity ?? Verbosity.Normal);
    }

    public comment(message: string, options?: WriteOptions): void
    {
        this.outputStream.toStdout(this.palette.comment(message), options?.verbosity ?? Verbosity.Normal);
    }

    public question(message: string, options?: WriteOptions): void
    {
        this.outputStream.toStdout(this.palette.question(message), options?.verbosity ?? Verbosity.Normal);
    }

    public success(message: string, options?: WriteOptions): void
    {
        this.outputStream.toStdout(
            `${this.palette.successGlyph()}${this.palette.success(message)}`,
            options?.verbosity ?? Verbosity.Normal
        );
    }

    /**
     * `"✗ "` when styling is on; empty when output must stay plain — for
     * composing failure lines whose glyph must obey the same gate
     * `success()` applies internally.
     */
    public failureGlyph(): string
    {
        return this.palette.failureGlyph();
    }

    /** `"⚠ "` when styling is on; empty when output must stay plain. */
    public warningGlyph(): string
    {
        return this.palette.warningGlyph();
    }

    public warn(message: string, options?: WriteOptions): void
    {
        if (options?.verbosity !== undefined && this.verbosityLevel < options.verbosity)
        {
            return;
        }

        this.outputStream.toStderr(this.palette.warn(message));
    }

    /** High-visibility block for critical notices. Always emits, even under `--quiet`. */
    public alert(message: string): void
    {
        this.outputStream.toStderr("", { ignoreQuiet: true });
        this.outputStream.toStderr(this.palette.alert(`  ${message}  `), { ignoreQuiet: true });
        this.outputStream.toStderr("", { ignoreQuiet: true });
    }

    /** Always emits, even under `--quiet` — quiet silences noise, never failures. */
    public error(message: string): void
    {
        this.outputStream.toStderr(this.palette.error(message), { ignoreQuiet: true });
    }

    /**
     * Strips terminal control characters (C0 controls, DEL, and C1
     * controls — the ANSI/CSI/OSC escape introducers) from text the
     * command did not author, so it can be interpolated into any write
     * verb safely. Without it, a crafted argv value, prompt answer, or
     * file line echoed back to the terminal can recolour output,
     * retitle the window, or spoof extra lines. Sanitising the value
     * before a verb styles it leaves the palette's own escapes intact.
     */
    public sanitise(untrustedText: string): string
    {
        return ControlCharacterSanitiser.sanitise(untrustedText);
    }

    /**
     * Renders one or more copyable shell commands set off from the
     * surrounding output — the "next, run:" pattern generator commands
     * finish with. Commands are indented plain-highlighted lines with
     * no decoration around them, so copy-paste stays safe.
     */
    public commandHint(command: string | readonly string[], options?: CommandHintOptions): void
    {
        const commands = typeof command === "string" ? [command] : command;

        this.newline();
        this.comment(options?.lead ?? "Next, run:");
        this.newline();

        for (const singleCommand of commands)
        {
            this.line(`  ${this.palette.commandText(singleCommand)}`);
        }

        this.newline();
    }

    // ── Prompts (lazy @clack/prompts) ────────────────────────────────

    public async ask(question: string, options?: AskOptions): Promise<string>
    {
        return this.prompter.ask(question, options);
    }

    public async secret(question: string): Promise<string>
    {
        return this.prompter.secret(question);
    }

    public async confirm(question: string, options?: ConfirmOptions): Promise<boolean>
    {
        return this.prompter.confirm(question, options);
    }

    public async suggest(question: string, suggestions: readonly string[], options?: AskOptions): Promise<string>
    {
        return this.prompter.suggest(question, suggestions, options);
    }

    public async choice(
        question: string,
        options: readonly (string | ChoiceOption)[],
        config?: SingleChoiceConfig
    ): Promise<string>;
    public async choice(
        question: string,
        options: readonly (string | ChoiceOption)[],
        config: MultipleChoiceConfig
    ): Promise<readonly string[]>;
    public async choice(
        question: string,
        options: readonly (string | ChoiceOption)[],
        config?: SingleChoiceConfig | MultipleChoiceConfig
    ): Promise<string | readonly string[]>
    {
        if (config?.multiple === true)
        {
            return this.prompter.choice(question, options, config);
        }

        return this.prompter.choice(question, options, config);
    }

    // ── Progress (lazy ora / cli-progress / listr2) ──────────────────

    public async spinner(text: string): Promise<SpinnerHandle>
    {
        return Spinner.start(text, this.canDecorate(), {
            writeStart: (startText) => this.line(startText),
            writeSucceed: (succeedText) => this.success(succeedText),
            writeFail: (failText) => this.error(failText),
            writeWarning: (warningText) => this.warn(warningText),
        });
    }

    /** Runs `work` under a spinner, resolving/failing it automatically; rethrows the work's error. */
    public async spin<ResultType>(text: string, work: () => Promise<ResultType>): Promise<ResultType>
    {
        const spinnerHandle = await this.spinner(text);

        try
        {
            const result = await work();
            spinnerHandle.succeed();

            return result;
        }
        catch (error)
        {
            spinnerHandle.fail();
            throw error;
        }
    }

    public async progress(total: number, options?: { readonly label?: string }): Promise<ProgressHandle>
    {
        return ProgressBar.start(total, options?.label ?? "Progress", this.canDecorate(), {
            writeStart: (startText) => this.line(startText),
            writeFinish: (finishText) => this.success(finishText),
            writeWarning: (warningText) => this.warn(warningText),
        });
    }

    public async tasks(taskSequence: readonly ConsoleTask[]): Promise<void>
    {
        // Plain (our own palette lines) whenever ANSI is off: listr2's
        // renderers colour their output regardless of the run's ANSI
        // preference, so the library is only used when styling is wanted.
        const renderMode = this.isQuiet()
            ? TaskListRenderMode.Silent
            : this.canDecorate()
                ? TaskListRenderMode.Decorated
                : this.ansiEnabled
                    ? TaskListRenderMode.Simple
                    : TaskListRenderMode.Plain;

        await TaskList.run(taskSequence, renderMode, {
            writeStep: (title) => this.line(title),
            writeSucceed: (title) => this.success(title),
            writeFail: (title) => this.error(title),
            writeSkip: (title, reason) => this.comment(`${title} — skipped (${reason})`),
            writeWarning: (warningText) => this.warn(warningText),
        });
    }

    // ── Tables, boxes, banner ────────────────────────────────────────

    public table(
        headers: readonly string[],
        rows: readonly (readonly string[])[],
        options?: TableRenderOptions
    ): void
    {
        this.outputStream.toStdout(this.tableRenderer.render(headers, rows, options));
    }

    /**
     * A box around `lines`, kept within the terminal's width: a line too
     * long for it is wrapped onto the rows below. Written to anything but
     * a terminal, such as a file, where nothing wraps a long line, the box
     * is drawn at its content's width.
     */
    public box(title: string | null, lines: readonly BoxLine[]): void
    {
        this.outputStream.toStdout(this.boxRenderer.render(title, lines, this.terminalWidth()));
    }

    /** The figlet framework banner (lazy import; silently skipped when unavailable or quiet). */
    public async banner(): Promise<void>
    {
        if (this.isQuiet())
        {
            return;
        }

        const bannerText = await new VoltisBanner((warningText) => this.warn(warningText)).render();

        if (bannerText === null)
        {
            return;
        }

        this.outputStream.toStdout(this.palette.brand(bannerText));
    }

    // ── State ────────────────────────────────────────────────────────

    /**
     * The active style palette, for renderers composing multi-part
     * lines that the write verbs alone cannot express (framework
     * renderers use this; simple commands rarely need it).
     */
    public get styles(): StylePalette
    {
        return this.palette;
    }

    public get verbosity(): Verbosity
    {
        return this.verbosityLevel;
    }

    public get interactive(): boolean
    {
        return this.interactiveEnabled;
    }

    public get ansiEnabled(): boolean
    {
        return this.ansiEnabledValue;
    }

    public isQuiet(): boolean
    {
        return this.verbosityLevel === Verbosity.Quiet;
    }

    public isVerbose(): boolean
    {
        return this.verbosityLevel >= Verbosity.Verbose;
    }

    public isVeryVerbose(): boolean
    {
        return this.verbosityLevel >= Verbosity.VeryVerbose;
    }

    public isDebug(): boolean
    {
        return this.verbosityLevel >= Verbosity.Debug;
    }

    private canDecorate(): boolean
    {
        return this.ansiEnabledValue
            && this.outputStream.isStdoutInteractiveTerminal()
            && this.isQuiet() === false;
    }

    private resolveAnsiEnabled(ansiMode: AnsiMode, stdout: NodeJS.WriteStream): boolean
    {
        if (ansiMode === AnsiMode.Always)
        {
            return true;
        }

        if (ansiMode === AnsiMode.Never)
        {
            return false;
        }

        return stdout.isTTY === true;
    }

    /**
     * The terminal's width in columns, or `null` when standard output is
     * not a terminal, or is one that reports no width.
     */
    private terminalWidth(): number | null
    {
        const columns: unknown = this.standardOutput.columns;

        if (this.standardOutput.isTTY !== true || typeof columns !== "number")
        {
            return null;
        }

        return Number.isSafeInteger(columns) && columns > 0 ? columns : null;
    }
}
