import type { Ora } from "ora";

import { OptionalLibraryImporter } from "#voltis/modules/Console/Io/OptionalLibraryImporter";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";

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
    /** Surfaces a present-but-broken library before degrading — see {@link OptionalLibraryImporter}. */
    readonly writeWarning: (text: string) => void;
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
        fallbackWriters: SpinnerFallbackWriters,
        // The literal specifier stays here so the bundler's static
        // analysis (and --external marking) sees it; tests inject a
        // failing importer through this seam.
        importLibrary: () => Promise<typeof import("ora")> = () => import("ora")
    ): Promise<Spinner>
    {
        if (decorated)
        {
            const oraModule = await OptionalLibraryImporter.import("ora", importLibrary, fallbackWriters.writeWarning);

            if (oraModule !== null)
            {
                try
                {
                    return new Spinner(oraModule.default({ text: text }).start(), fallbackWriters, text);
                }
                catch (spinnerStartError)
                {
                    // A cosmetic component must never take a command down:
                    // surface the failure, then degrade like every other
                    // plain-mode path.
                    const reason = ThrownValueDescriber.messageOf(spinnerStartError);
                    fallbackWriters.writeWarning(
                        `The 'ora' spinner failed to start — falling back to plain output. Reason: ${reason}`
                    );
                }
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
