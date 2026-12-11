import { ConsoleError } from "#voltis/modules/Console/Errors/ConsoleError";

/**
 * Thrown when a generator runs outside a Voltis application root —
 * generated files belong to a project, so there must be one.
 */
export class NotAVoltisAppRootError extends ConsoleError
{
    public static override readonly displayName: string = "NotAVoltisAppRootError";

    public override readonly code = "not-a-voltis-app-root" as const;

    public constructor(basePath: string, options?: { cause?: unknown })
    {
        super(
            `'${basePath}' does not look like a Voltis application root ` +
            `(expected a package.json and a bootstrap/App.ts). ` +
            `Run generators from your app's root directory.`,
            options
        );
        this.name = "NotAVoltisAppRootError";
    }
}
