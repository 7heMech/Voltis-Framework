import { ViewError } from "#voltis/modules/View/Errors/ViewError";

/**
 * Thrown by the `voltis()` Vite plugin when the options it was given in
 * `vite.config.ts` cannot be used: no entries, an entry that is not a
 * path from the application's root, or a development server address
 * that is not an address alone or that names port 0. Vite reports it
 * as it reads its config, before any build or server starts.
 */
export class InvalidVitePluginOptionsError extends ViewError
{
    public static override readonly displayName: string = "InvalidVitePluginOptionsError";

    public override readonly code = "view-invalid-vite-plugin-options" as const;

    public constructor(problem: string, options?: { cause?: unknown })
    {
        super(`voltis() in vite.config.ts was given options it cannot use: ${problem}`, options);
        this.name = "InvalidVitePluginOptionsError";
    }
}
