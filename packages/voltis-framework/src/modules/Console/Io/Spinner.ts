import type { Ora } from "ora";

/**
 * The Voltis-defined spinner surface handed back by `io.spinner()` —
 * a structural type so the wrapped library never leaks into public
 * signatures.
 */
export type SpinnerHandle = {
    update(text: string): void;
    succeed(text?: string): void;
    fail(text?: string): void;
    stop(): void;
};

/**
 * Plain-mode writers used when the spinner cannot (or should not)
 * animate: non-TTY streams, `--no-ansi`, `--quiet`, or the library
 * being unavailable in a production bundle. Degradation emits simple
 * start / outcome lines instead — a CI log stays readable and free of
 * control codes.
 */
export type SpinnerFallbackWriters = {
    readonly writeStart: (text: string) => void;
    readonly writeSucceed: (text: string) => void;
    readonly writeFail: (text: string) => void;
};

/**
 * One class, two modes: an `ora`-backed animated spinner when the
 * terminal can decorate, and a line-based fallback otherwise. `ora` is
 * imported lazily inside `start()` so it never reaches the HTTP
 * production bundle; an import failure silently selects plain mode.
 */
export class Spinner implements SpinnerHandle
{
    public static readonly displayName: string = "Spinner";

    private readonly oraSpinner: Ora | null;
    private readonly fallbackWriters: SpinnerFallbackWriters;
    private currentText: string;

    private constructor(oraSpinner: Ora | null, fallbackWriters: SpinnerFallbackWriters, initialText: string)
    {
        this.oraSpinner = oraSpinner;
        this.fallbackWriters = fallbackWriters;
        this.currentText = initialText;
    }

    public static async start(
        text: string,
        decorated: boolean,
        fallbackWriters: SpinnerFallbackWriters
    ): Promise<Spinner>
    {
        if (decorated)
        {
            try
            {
                const oraModule = await import("ora");
                const oraSpinner = oraModule.default({ text: text }).start();

                return new Spinner(oraSpinner, fallbackWriters, text);
            }
            catch
            {
                // Library unavailable (externalised production bundle) —
                // degrade to plain-line mode below.
            }
        }

        fallbackWriters.writeStart(`${text}...`);

        return new Spinner(null, fallbackWriters, text);
    }

    public update(text: string): void
    {
        this.currentText = text;

        if (this.oraSpinner !== null)
        {
            this.oraSpinner.text = text;
        }
    }

    public succeed(text?: string): void
    {
        if (this.oraSpinner !== null)
        {
            this.oraSpinner.succeed(text);
            return;
        }

        this.fallbackWriters.writeSucceed(text ?? this.currentText);
    }

    public fail(text?: string): void
    {
        if (this.oraSpinner !== null)
        {
            this.oraSpinner.fail(text);
            return;
        }

        this.fallbackWriters.writeFail(text ?? this.currentText);
    }

    public stop(): void
    {
        if (this.oraSpinner !== null)
        {
            this.oraSpinner.stop();
        }
    }
}
