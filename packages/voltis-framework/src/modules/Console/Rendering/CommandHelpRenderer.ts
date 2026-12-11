import type { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import { TextWidth } from "#voltis/modules/Console/Io/TextWidth";
import { GlobalOptionDefinitions } from "#voltis/modules/Console/Signature/GlobalOptionDefinitions";
import type { CommandHelpText } from "#voltis/modules/Console/Signature/SignatureUsageComposer";

export type CommandHelpRenderOptions = {
    readonly commandName: string;
    readonly description: string | null;
    readonly helpText: CommandHelpText;
};

/**
 * Renders `voltis <command> --help` / `voltis help <command>` from the
 * composed grammar rows — description, usage, arguments, options, and
 * the shared global options. Pure presentation: the content comes from
 * `SignatureUsageComposer`, so help can render from the manifest alone
 * without loading the command class.
 */
export class CommandHelpRenderer
{
    public static readonly displayName: string = "CommandHelpRenderer";

    private readonly io: ConsoleIo;

    public constructor(io: ConsoleIo)
    {
        this.io = io;
    }

    public render(options: CommandHelpRenderOptions): void
    {
        this.io.newline();

        if (options.description !== null)
        {
            this.io.line(`  ${this.io.styles.heading("Description:")}`);
            this.io.line(`    ${options.description}`);
            this.io.newline();
        }

        this.io.line(`  ${this.io.styles.heading("Usage:")}`);
        this.io.line(`    ${options.helpText.usageLine}`);
        this.io.newline();

        this.renderRowSection("Arguments:", options.helpText.argumentRows);
        this.renderRowSection("Options:", options.helpText.optionRows);
        this.renderRowSection("Global options:", GlobalOptionDefinitions.rows().map((row) => [row.flags, row.description] as const));
    }

    private renderRowSection(heading: string, rows: readonly (readonly [string, string])[]): void
    {
        if (rows.length === 0)
        {
            return;
        }

        this.io.line(`  ${this.io.styles.heading(heading)}`);

        const widestLeftColumn = Math.max(...rows.map((row) => TextWidth.of(row[0])));

        for (const row of rows)
        {
            this.io.line(`    ${this.io.styles.commandName(TextWidth.padEnd(row[0], widestLeftColumn + 2))}${this.io.styles.muted(row[1])}`);
        }

        this.io.newline();
    }
}
