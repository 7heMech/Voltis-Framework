import { ConsoleError } from "@voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when a stub template references `{{ tokens }}` the generator
 * supplied no values for — a silently half-rendered stub is worse than
 * a loud failure.
 */
export class StubRenderingError extends ConsoleError
{
    public static override readonly displayName: string = "StubRenderingError";

    public override readonly code = "stub-rendering-failed" as const;

    public constructor(missingTokens: readonly string[], options?: { cause?: unknown })
    {
        super(
            `Stub rendering is missing values for: ${missingTokens.join(", ")}. ` +
            "Every {{ token }} in a stub template must have a matching token entry.",
            options
        );
        this.name = "StubRenderingError";
    }
}
