import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when a composed generator target resolves outside the tree it
 * aims at — `modules/` or `shared/`. The framework's own generators
 * never reach it: the class-name regex and module membership against
 * real directories keep their targets inside. A custom generator's
 * `targetDirectory()` segments or `deriveClassName()` override can,
 * and this refusal is what keeps its write inside the application.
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
