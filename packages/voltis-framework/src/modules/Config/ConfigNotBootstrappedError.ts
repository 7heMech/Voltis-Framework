/** The global helper whose read arrived before the Config module published what it needs. */
export type ConfigHelperName = "config" | "env";

/**
 * Thrown by the global config accessors when `config()` or `env()` is
 * read before the Config module has published the state that read
 * needs — the repository for `config()`, the validated env for
 * `env()`. It is a typed class rather than a plain `Error` so a
 * caller that runs with no booted application, such as the bootless
 * console tier importing userland files, can recognise the read by
 * class instead of by message text.
 */
export class ConfigNotBootstrappedError extends Error
{
    public static readonly displayName: string = "ConfigNotBootstrappedError";

    public readonly helperName: ConfigHelperName;

    public constructor(helperName: ConfigHelperName)
    {
        super(ConfigNotBootstrappedError.messageFor(helperName));
        this.name = "ConfigNotBootstrappedError";
        this.helperName = helperName;
    }

    private static messageFor(helperName: ConfigHelperName): string
    {
        if (helperName === "config")
        {
            return "config() was called before the Config module finished bootstrapping. " +
                "Ensure the Application has started booting before reading config at runtime.";
        }

        return "env() was called before environment schema validation completed. " +
            "env() is only valid inside config/*.ts files during ConfigBootstrapper's load phase.";
    }
}
