import chalk, { Chalk } from "chalk";
import type { ChalkInstance } from "chalk";

/**
 * The console module's single styling source. Wraps a chalk instance
 * with an explicit colour level — level 0 when ANSI is disabled, the
 * detected depth (minimum 1, for forced-colour non-TTY runs) when
 * enabled — so output gating never depends on chalk's global
 * environment sniffing.
 *
 * Colour vocabulary follows the Logging `PrettyFormatter` conventions:
 * magenta brand, blue info, green success, yellow warnings/headings,
 * red errors, gray for muted commentary.
 */
export class StylePalette
{
    public static readonly displayName: string = "StylePalette";

    private readonly chalkInstance: ChalkInstance;
    private readonly ansiEnabled: boolean;

    public constructor(ansiEnabled: boolean)
    {
        this.ansiEnabled = ansiEnabled;
        this.chalkInstance = new Chalk({ level: ansiEnabled ? StylePalette.resolveColourDepth() : 0 });
    }

    public info(text: string): string
    {
        return this.chalkInstance.blue(text);
    }

    public success(text: string): string
    {
        return this.chalkInstance.green(text);
    }

    public warn(text: string): string
    {
        return this.chalkInstance.yellow(text);
    }

    public error(text: string): string
    {
        return this.chalkInstance.red.bold(text);
    }

    public alert(text: string): string
    {
        return this.chalkInstance.bgRed.white(text);
    }

    public comment(text: string): string
    {
        return this.chalkInstance.gray(text);
    }

    public question(text: string): string
    {
        return this.chalkInstance.cyan(text);
    }

    public commandText(text: string): string
    {
        return this.chalkInstance.cyan.bold(text);
    }

    public commandName(text: string): string
    {
        return this.chalkInstance.green(text);
    }

    public heading(text: string): string
    {
        return this.chalkInstance.yellow(text);
    }

    public brand(text: string): string
    {
        return this.chalkInstance.magenta(text);
    }

    public muted(text: string): string
    {
        return this.chalkInstance.gray(text);
    }

    public bold(text: string): string
    {
        return this.chalkInstance.bold(text);
    }

    /** `"✔ "` when styling is on; empty when output must stay plain. */
    public successGlyph(): string
    {
        return this.ansiEnabled ? "✔ " : "";
    }

    private static resolveColourDepth(): 1 | 2 | 3
    {
        // chalk's detected level reflects the real terminal capability;
        // clamp to at least basic colour so `--ansi` on a non-TTY
        // stream still produces escapes as explicitly requested.
        if (chalk.level === 2 || chalk.level === 3)
        {
            return chalk.level;
        }

        return 1;
    }
}
