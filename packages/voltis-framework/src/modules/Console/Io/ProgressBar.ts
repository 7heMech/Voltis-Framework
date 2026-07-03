import type { SingleBar } from "cli-progress";

/**
 * The Voltis-defined progress surface handed back by `io.progress()` —
 * structural, so `cli-progress` never leaks into public signatures.
 */
export type ProgressHandle = {
    advance(step?: number): void;
    update(current: number): void;
    finish(): void;
};

export type ProgressFallbackWriters = {
    readonly writeStart: (text: string) => void;
    readonly writeFinish: (text: string) => void;
};

/**
 * One class, two modes: a real `cli-progress` bar on a decoratable
 * terminal, or a start-line / finish-line pair everywhere else (CI
 * pipes get two clean lines, never a redrawn bar). The library is
 * imported lazily inside `start()`; an import failure selects plain
 * mode.
 */
export class ProgressBar implements ProgressHandle
{
    public static readonly displayName: string = "ProgressBar";

    private readonly bar: SingleBar | null;
    private readonly fallbackWriters: ProgressFallbackWriters;
    private readonly label: string;
    private readonly total: number;
    private current: number;

    private constructor(
        bar: SingleBar | null,
        fallbackWriters: ProgressFallbackWriters,
        label: string,
        total: number
    )
    {
        this.bar = bar;
        this.fallbackWriters = fallbackWriters;
        this.label = label;
        this.total = total;
        this.current = 0;
    }

    public static async start(
        total: number,
        label: string,
        decorated: boolean,
        fallbackWriters: ProgressFallbackWriters
    ): Promise<ProgressBar>
    {
        if (decorated)
        {
            try
            {
                const progressModule = await import("cli-progress");
                const bar = new progressModule.SingleBar(
                    {
                        format: `${label} {bar} {value}/{total}`,
                        hideCursor: true,
                        clearOnComplete: false,
                    },
                    progressModule.Presets.shades_classic
                );

                bar.start(total, 0);

                return new ProgressBar(bar, fallbackWriters, label, total);
            }
            catch
            {
                // Library unavailable — plain start/finish lines below.
            }
        }

        fallbackWriters.writeStart(`${label} (0/${total})`);

        return new ProgressBar(null, fallbackWriters, label, total);
    }

    public advance(step: number = 1): void
    {
        this.update(this.current + step);
    }

    public update(current: number): void
    {
        this.current = Math.min(current, this.total);

        if (this.bar !== null)
        {
            this.bar.update(this.current);
        }
    }

    public finish(): void
    {
        if (this.bar !== null)
        {
            this.bar.update(this.total);
            this.bar.stop();
            return;
        }

        this.fallbackWriters.writeFinish(`${this.label} (${this.total}/${this.total})`);
    }
}
