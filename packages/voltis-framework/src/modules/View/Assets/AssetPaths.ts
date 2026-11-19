import { join as joinPath } from "node:path";

/**
 * Where an application's front-end build and its development server's
 * address are kept. The Vite plugin, which writes them, and the server,
 * which reads them, both take the paths from here, so the two can never
 * disagree about a folder's name.
 *
 * The paths are conventions, not settings: the build is written to
 * `public/build`, where the server already serves files from, and the
 * address of a running Vite development server is written to
 * `storage/framework/vite.hot`.
 */
export class AssetPaths
{
    public static readonly displayName: string = "AssetPaths";

    /** The folder a front-end build is written to, from the application's root. */
    public static readonly BUILD_FOLDER: string = "public/build";

    /** The URL path the build folder's files are served under. */
    public static readonly BUILD_URL_PATH: string = "/build/";

    /** The manifest Vite writes with a build, from the build folder. */
    private static readonly MANIFEST_FILE_IN_BUILD_FOLDER: string = ".vite/manifest.json";

    /** The file that holds a running development server's origin, from the application's root. */
    private static readonly HOT_FILE: string = "storage/framework/vite.hot";

    private readonly applicationBasePath: string;

    public constructor(applicationBasePath: string)
    {
        this.applicationBasePath = applicationBasePath;
    }

    /** The application's root folder, which every other path here is under. */
    public get applicationRoot(): string
    {
        return this.applicationBasePath;
    }

    /** The absolute path of the build's manifest. */
    public get manifestFile(): string
    {
        return joinPath(this.applicationBasePath, AssetPaths.BUILD_FOLDER, AssetPaths.MANIFEST_FILE_IN_BUILD_FOLDER);
    }

    /** The absolute path of the file a running development server's origin is written to. */
    public get hotFile(): string
    {
        return joinPath(this.applicationBasePath, AssetPaths.HOT_FILE);
    }
}
