import { ViewError } from "@voltis/modules/View/Errors/ViewError";

/**
 * Thrown when the manifest of the front-end build cannot be read as
 * one: its bytes are not UTF-8, it is not JSON, or what it holds is not
 * the shape of a build's manifest. It is thrown as the HTTP server
 * starts, so a damaged build stops the server before it answers a
 * request, and otherwise by the first `assets()` call that reads the
 * manifest.
 */
export class AssetManifestInvalidError extends ViewError
{
    public static override readonly displayName: string = "AssetManifestInvalidError";

    public override readonly code = "view-asset-manifest-invalid" as const;

    /** The absolute path of the manifest. */
    public readonly manifestPath: string;

    public constructor(manifestPath: string, problem: string, options?: { cause?: unknown })
    {
        super(
            `The front-end build's manifest at '${manifestPath}' cannot be used: ${problem}. ` +
            "Run `bun voltis build` to write it again.",
            options
        );
        this.name = "AssetManifestInvalidError";
        this.manifestPath = manifestPath;
    }
}
