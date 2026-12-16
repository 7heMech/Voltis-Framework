import { ViewError } from "#voltis/modules/View/Errors/ViewError";

/**
 * Thrown by a view's `assets()` when the application has no front-end
 * build to read: there is no manifest in the build folder, and no Vite
 * development server is running to serve the entry instead.
 */
export class AssetManifestMissingError extends ViewError
{
    public static override readonly displayName: string = "AssetManifestMissingError";

    public override readonly code = "view-asset-manifest-missing" as const;

    /** The absolute path the manifest was looked for at. */
    public readonly manifestPath: string;

    public constructor(manifestPath: string, options?: { cause?: unknown })
    {
        super(
            `assets() found no front-end build: there is no manifest at '${manifestPath}'. ` +
            "Run `bun voltis build` to make one. In development, start the Vite development server " +
            "and the page loads its entries from that server.",
            options
        );
        this.name = "AssetManifestMissingError";
        this.manifestPath = manifestPath;
    }
}
