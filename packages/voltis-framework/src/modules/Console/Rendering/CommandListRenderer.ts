import type { ConsoleIo } from "#voltis/modules/Console/Io/ConsoleIo";
import { TextWidth } from "#voltis/modules/Console/Io/TextWidth";
import { GlobalOptionDefinitions } from "#voltis/modules/Console/Signature/GlobalOptionDefinitions";

export type CommandListEntry = {
    readonly name: string;
    readonly description: string;
};

export type CommandListRenderOptions = {
    readonly entries: readonly CommandListEntry[];
    readonly frameworkVersion: string;
    readonly showBanner: boolean;
};

/**
 * Renders the bare `voltis` / `voltis list` view: banner, version,
 * usage, global options, and every known command grouped by its
 * colon-namespace prefix — ungrouped commands first, then namespaces
 * alphabetically under a heading line. Reads only pre-collected
 * entries, so listing never loads a command class or resolves DI.
 */
export class CommandListRenderer
{
    public static readonly displayName: string = "CommandListRenderer";

    private readonly io: ConsoleIo;

    public constructor(io: ConsoleIo)
    {
        this.io = io;
    }

    public async render(options: CommandListRenderOptions): Promise<void>
    {
        if (options.showBanner)
        {
            await this.io.banner();
        }

        this.io.newline();
        this.io.line(`  ${this.io.styles.bold(`Voltis Framework ${options.frameworkVersion}`)}${this.io.styles.muted(` · bun ${Bun.version}`)}`);
        this.io.newline();

        this.io.line(`  ${this.io.styles.heading("Usage:")}`);
        this.io.line("    voltis <command> [arguments] [options]");
        this.io.newline();

        this.renderGlobalOptions();
        this.renderCommandGroups(options.entries);
    }

    private renderGlobalOptions(): void
    {
        this.io.line(`  ${this.io.styles.heading("Global options:")}`);

        const rows = GlobalOptionDefinitions.rows();
        const widestFlags = Math.max(...rows.map((row) => TextWidth.of(row.flags)));

        for (const row of rows)
        {
            this.io.line(`    ${TextWidth.padEnd(row.flags, widestFlags + 2)}${this.io.styles.muted(row.description)}`);
        }

        this.io.newline();
    }

    private renderCommandGroups(entries: readonly CommandListEntry[]): void
    {
        if (entries.length === 0)
        {
            return;
        }

        this.io.line(`  ${this.io.styles.heading("Available commands:")}`);

        const widestName = Math.max(...entries.map((entry) => TextWidth.of(entry.name)));

        const ungrouped = entries
            .filter((entry) => entry.name.includes(":") === false)
            .sort((left, right) => left.name.localeCompare(right.name));

        for (const entry of ungrouped)
        {
            this.renderCommandRow(entry, widestName);
        }

        const namespaces = [...new Set(
            entries
                .filter((entry) => entry.name.includes(":"))
                .map((entry) => entry.name.slice(0, entry.name.indexOf(":")))
        )].sort();

        for (const namespace of namespaces)
        {
            this.io.line(`   ${this.io.styles.heading(namespace)}`);

            const namespacedEntries = entries
                .filter((entry) => entry.name.startsWith(`${namespace}:`))
                .sort((left, right) => left.name.localeCompare(right.name));

            for (const entry of namespacedEntries)
            {
                this.renderCommandRow(entry, widestName);
            }
        }

        this.io.newline();
    }

    private renderCommandRow(entry: CommandListEntry, widestName: number): void
    {
        const paddedName = TextWidth.padEnd(entry.name, widestName + 4);

        this.io.line(`    ${this.io.styles.commandName(paddedName)}${this.io.styles.muted(entry.description)}`);
    }
}
