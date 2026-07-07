/**
 * The framework-owned global flags injected into every command's parse
 * rather than redeclared per command. They are stripped by
 * `GlobalFlagExtractor` before signature parsing, so command signatures
 * may not reuse these names or shortcuts (enforced at declaration time
 * by `CommandSignature`).
 */
export type GlobalOptionRow = {
    readonly flags: string;
    readonly description: string;
};

export class GlobalOptionDefinitions
{
    public static readonly displayName: string = "GlobalOptionDefinitions";

    private static readonly reservedNames: ReadonlySet<string> = new Set([
        "help",
        "quiet",
        "no-interaction",
        "verbose",
        "ansi",
        "no-ansi",
        "version",
    ]);

    private static readonly reservedShortcuts: ReadonlySet<string> = new Set(["h", "q", "n", "v", "V"]);

    public static isReservedName(fieldName: string): boolean
    {
        return GlobalOptionDefinitions.reservedNames.has(fieldName);
    }

    public static isReservedShortcut(shortcut: string): boolean
    {
        return GlobalOptionDefinitions.reservedShortcuts.has(shortcut);
    }

    /**
     * Display rows for help and list output — the single source the
     * renderers read so the documented flag set can never drift from
     * the parsed one.
     */
    public static rows(): readonly GlobalOptionRow[]
    {
        return [
            { flags: "-h, --help", description: "Show help for a command" },
            { flags: "-q, --quiet", description: "Suppress all output except errors" },
            { flags: "-v|-vv|-vvv", description: "Increase output verbosity" },
            { flags: "-n, --no-interaction", description: "Never ask interactive questions" },
            { flags: "    --ansi|--no-ansi", description: "Force ANSI colour on or off" },
            { flags: "-V, --version", description: "Print the Voltis framework version" },
        ];
    }
}
