import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when a composed generator target path resolves outside the
 * app root. Upstream validation (class-name regex, module membership
 * against real directories) makes this unconstructible today — the
 * assertion exists so a future loosening of either validator can
 * never silently become a file write outside the application.
 */
export class GeneratorPathEscapeError extends ConsoleError
{
    public static override readonly displayName: string = "GeneratorPathEscapeError";

    public override readonly code = "generator-path-escape" as const;

    public constructor(targetPath: string, containmentPath: string, options?: { cause?: unknown })
    {
        super(
            `Refusing to generate '${targetPath}' — it resolves outside '${containmentPath}'. ` +
            "Generated artefacts must stay inside the application tree they target.",
            options
        );
        this.name = "GeneratorPathEscapeError";
    }
}
