/**
 * Which of an application's files the `dev` command restarts the server
 * for: the folders it watches, the files in the application's root, and
 * the rule that judges one changed path.
 *
 * The server is restarted for anything it reads as it starts:
 *
 * - **`modules/`, `shared/`, `config/` and `bootstrap/`**, the server's
 *   own source, views included.
 * - **`public/`**, since the server lists the files it serves from it
 *   as it starts. In development it also looks again after a request
 *   that matched no route of its own path, the fallback route's
 *   requests among them, so a file added to the folder is usually
 *   served without a restart. The restart covers the servers that never
 *   look again: one whose application has a route matching every path,
 *   and one run in another environment.
 * - **`main.ts`, `env.schema.ts` and `.env`** in the root.
 *
 * And never for a file the server does not read under `dev`:
 *
 * - **`modules/<Name>/resources/` and `shared/resources/`** hold browser
 *   code, which the Vite development server serves and updates in the
 *   open page itself.
 * - **`public/build/`** holds a front-end build, which pages under `dev`
 *   do not load.
 * - **A name that starts with a dot, or ends with `~`**, is an editor's
 *   or a tool's working file, as a swap file is. The one exception is
 *   `public/.well-known/`, which the server serves.
 */
export class WatchedSourcePaths
{
    public static readonly displayName: string = "WatchedSourcePaths";

    /** How the application's root names itself as a path from the root. */
    public static readonly ROOT_FOLDER: string = ".";

    /** The folders watched with everything under them, each from the application's root. */
    public static readonly FOLDERS: readonly string[] = ["modules", "shared", "config", "bootstrap", "public"];

    /** The files in the application's root a change to which restarts the server. */
    public static readonly ROOT_FILES: readonly string[] = ["main.ts", "env.schema.ts", ".env"];

    private static readonly MODULES_FOLDER: string = "modules";
    private static readonly SHARED_FOLDER: string = "shared";
    private static readonly BROWSER_CODE_FOLDER: string = "resources";
    private static readonly PUBLIC_FOLDER: string = "public";
    private static readonly FRONT_END_BUILD_FOLDER: string = "build";
    private static readonly SERVED_DOT_FOLDER: string = ".well-known";

    /** Whether `folderName` is one of the watched folders. */
    public static isWatchedFolder(folderName: string): boolean
    {
        return WatchedSourcePaths.FOLDERS.includes(folderName);
    }

    /**
     * Whether a change at `relativePath`, a path from the application's
     * root with `/` between its parts, restarts the server. A watched
     * folder named alone was itself created, removed or replaced, which
     * restarts the server too.
     */
    public static restartsServer(relativePath: string): boolean
    {
        const segments = relativePath.split("/");
        const firstSegment = segments[0];

        if (firstSegment === undefined || segments.includes(""))
        {
            return false;
        }

        if (segments.length === 1)
        {
            return WatchedSourcePaths.ROOT_FILES.includes(firstSegment)
                || WatchedSourcePaths.isWatchedFolder(firstSegment);
        }

        if (WatchedSourcePaths.isWatchedFolder(firstSegment) === false)
        {
            return false;
        }

        if (WatchedSourcePaths.isInsideFrontEndFolder(segments))
        {
            return false;
        }

        return segments.every(
            (segment, index) => WatchedSourcePaths.isWorkingFileName(segment) === false
                || WatchedSourcePaths.isServedDotFolder(segments, index)
        );
    }

    /**
     * Whether the path is inside one of the front end's folders, which
     * the server does not need restarting for:
     *
     * - **Browser code**, at `modules/<Name>/resources/` and
     *   `shared/resources/`. The server never loads it. The Vite
     *   development server serves it to the browser and updates the open
     *   page itself when a file changes, keeping the page's state. A
     *   restart would reload the page as well, losing that state.
     * - **The front-end build**, at `public/build/`. Under `dev` the
     *   pages load their front-end files from the Vite development
     *   server, never from a build, so a build changes nothing they load.
     */
    private static isInsideFrontEndFolder(segments: readonly string[]): boolean
    {
        const [topFolder, secondSegment, thirdSegment] = segments;

        if (topFolder === WatchedSourcePaths.MODULES_FOLDER)
        {
            return thirdSegment === WatchedSourcePaths.BROWSER_CODE_FOLDER;
        }

        if (topFolder === WatchedSourcePaths.SHARED_FOLDER)
        {
            return secondSegment === WatchedSourcePaths.BROWSER_CODE_FOLDER;
        }

        return topFolder === WatchedSourcePaths.PUBLIC_FOLDER
            && secondSegment === WatchedSourcePaths.FRONT_END_BUILD_FOLDER;
    }

    /**
     * Whether one part of a path is a name an editor or another tool
     * gives a file of its own, rather than a file of the application:
     *
     * - **A name that starts with a dot** is a hidden file or folder,
     *   such as the swap file an editor keeps beside the file being
     *   edited (`.Post.ts.swp`), or the folder details a file manager
     *   writes (`.DS_Store`).
     * - **A name that ends with `~`** is a backup copy an editor writes
     *   as it saves (`Post.ts~`).
     *
     * An editor writes these as it opens and saves a file, often more
     * than once per save, so a change to one would restart the server
     * when no file of the application changed. Every part of a path is
     * checked, so a file inside a hidden folder is left out too. Two
     * dot names still restart the server: `.env`, which never reaches
     * this check because it is one of the root's files, and
     * `public/.well-known/`, which matches here and which
     * {@link restartsServer} lets through, since the server serves it.
     */
    private static isWorkingFileName(segment: string): boolean
    {
        return segment.startsWith(".") || segment.endsWith("~");
    }

    /** Whether the segment at `index` is `.well-known` directly inside `public/`. */
    private static isServedDotFolder(segments: readonly string[], index: number): boolean
    {
        return index === 1
            && segments[0] === WatchedSourcePaths.PUBLIC_FOLDER
            && segments[1] === WatchedSourcePaths.SERVED_DOT_FOLDER;
    }
}
