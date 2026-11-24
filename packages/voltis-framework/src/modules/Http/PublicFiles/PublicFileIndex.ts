import { lstatSync, realpathSync, statSync } from "node:fs";
import { PublicFileNameRule } from "@voltis/modules/Http/PublicFiles/PublicFileNameRule";
import type { PublicFile } from "@voltis/modules/Http/PublicFiles/Types/PublicFile";
import { LocalFile } from "@voltis/modules/Storage/LocalFile";
import type { LocalFileDescription } from "@voltis/modules/Storage/Types/LocalFileDescription";
import { log } from "@voltis/modules/Logging/Helpers/log";

/**
 * The files of the application's `public/` folder, by the URL path each
 * is served at. Only a file this index found by walking that folder is
 * ever served: a request's path is looked up in it as a key, and is
 * never joined to a directory or used as a pattern, so no path a client
 * sends can reach a file outside the folder.
 *
 * The walk leaves out every file and folder whose name starts with a
 * dot, apart from a `.well-known` folder directly inside `public/`: the
 * scan's options leave them out, and {@link PublicFileNameRule} is
 * checked over every path the scan returns as well. It also leaves out
 * every symbolic link inside the folder, which is never followed: not a
 * link to a file, not a link to a folder, and not a `.well-known` that
 * is itself a link. `public/` itself may be a link, since that is where
 * the application says its files are; the index records each file by
 * the folder's real path. It holds paths only: a file's size and
 * modification time are read when it is served, by {@link describe},
 * which also refuses a file reached through a link made after the walk.
 *
 * It is empty until {@link build} is called, which the server does as it
 * starts. A command or a queue worker never builds it.
 */
export class PublicFileIndex
{
    public static readonly displayName: string = "PublicFileIndex";

    /** The folder under the application's base path whose files are served. */
    public static readonly FOLDER_NAME: string = "public";

    /** Every file of the folder, at any depth, apart from those the scan options leave out. */
    private static readonly EVERY_FILE_PATTERN: string = "**/*";

    /** Every file of the `.well-known` folder, at any depth. */
    private static readonly WELL_KNOWN_FILE_PATTERN: string = ".well-known/**/*";

    /**
     * How both scans read the folder. Each is the scanner's default, and
     * each is written out so a change of default can never start serving
     * what the index leaves out: no entry whose name starts with a dot,
     * unless a pattern names it, as the `.well-known` one does; no
     * symbolic link followed, or returned; files only; and paths
     * relative to the folder, which become the URL paths.
     */
    private static readonly SCAN_OPTIONS = {
        dot: false,
        followSymlinks: false,
        onlyFiles: true,
        absolute: false,
    } as const;

    /** The error codes the disk gives for a path that names no folder or file. */
    private static readonly NO_SUCH_PATH_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);

    /** The least time between two walks made because a request found no file, in milliseconds. */
    private static readonly MINIMUM_REFRESH_INTERVAL_MS: number = 1_000;

    /** The most paths the warning about a refused name lists. */
    private static readonly MOST_PATHS_NAMED_IN_ONE_RECORD: number = 20;

    private readonly publicFolderPath: string | null;
    private readonly refreshesOnMiss: boolean;
    private filesByUrlPath: ReadonlyMap<string, LocalFile> = new Map();
    // Null until the first walk. A reading of performance.now().
    private lastWalkedAtMs: number | null = null;

    /**
     * `publicFolderPath` is the absolute path of the folder to serve, or
     * `null` for an index that never holds a file. `refreshesOnMiss` is
     * on in development only: a request that finds neither a file nor a
     * route then has the folder walked again, so a file added while the
     * server runs is served without a restart.
     */
    public constructor(options: { readonly publicFolderPath: string | null; readonly refreshesOnMiss: boolean })
    {
        this.publicFolderPath = options.publicFolderPath;
        this.refreshesOnMiss = options.refreshesOnMiss;
    }

    /** An index that holds no file and is never built, for a kernel with no application folder behind it. */
    public static empty(): PublicFileIndex
    {
        return new PublicFileIndex({ publicFolderPath: null, refreshesOnMiss: false });
    }

    /**
     * Walk the public folder and replace what the index holds with what
     * is there now. A folder that does not exist, and a path that is no
     * folder, give an empty index. A folder that changes while it is
     * being walked, so that a part of it the walk was reading is gone,
     * leaves the index as it was, with a warning; any other failure, a
     * permission error say, is thrown.
     */
    public build(): void
    {
        this.lastWalkedAtMs = performance.now();

        if (this.publicFolderPath === null)
        {
            return;
        }

        const folderRealPath = PublicFileIndex.realPathOfFolder(this.publicFolderPath);

        if (folderRealPath === null)
        {
            this.filesByUrlPath = new Map();
            log().channel("Server").debug("There is no public folder, so no public file is served.", { folder: this.publicFolderPath });

            return;
        }

        const walk = PublicFileIndex.walk(folderRealPath);

        if (walk.outcome === "changed-while-walked")
        {
            log().channel("Server").warn(
                "The public folder changed while it was being read, so the list of public files was left as it was. " +
                "The next walk reads it again.",
                { folder: this.publicFolderPath, reason: walk.reason }
            );

            return;
        }

        this.filesByUrlPath = walk.filesByUrlPath;

        if (walk.pathsRefusedByName.length > 0)
        {
            log().channel("Server").warn(
                "The scan of the public folder returned paths with a name that starts with a dot, which are never " +
                "served, so the index left them out. The scan is set to leave such names out itself, so this means " +
                "the scanner of the Bun version in use behaves differently from the one the framework was tested on.",
                {
                    folder: this.publicFolderPath,
                    pathsLeftOut: walk.pathsRefusedByName.length,
                    firstPathsLeftOut: walk.pathsRefusedByName.slice(0, PublicFileIndex.MOST_PATHS_NAMED_IN_ONE_RECORD),
                }
            );
        }

        log().channel("Server").debug(
            "The public file index was built.",
            { folder: this.publicFolderPath, folderRealPath: folderRealPath, files: walk.filesByUrlPath.size }
        );
    }

    /**
     * The public file served at `requestPath`, a request's path as it
     * was sent, or `null` when the index holds none there. Each segment
     * of the path is percent-decoded and the result is looked up
     * exactly: the case of a letter matters, and nothing is added,
     * removed or normalised. A path that cannot be decoded, and one
     * whose segment decodes to text holding a `/` or a NUL, names no
     * file.
     */
    public find(requestPath: string): PublicFile | null
    {
        if (this.filesByUrlPath.size === 0)
        {
            return null;
        }

        const urlPath = PublicFileIndex.decodeRequestPath(requestPath);

        if (urlPath === null)
        {
            return null;
        }

        const file = this.filesByUrlPath.get(urlPath);

        return file === undefined ? null : { urlPath: urlPath, file: file };
    }

    /**
     * What is at a public file's place on disk now, for serving it.
     * `found` is a regular file reached by the very path the walk
     * recorded, with no symbolic link anywhere on it. A file that has
     * gone is `missing`, and so is one that is now a link, or that sits
     * in a folder that was replaced by a link after the walk: such a
     * path leads somewhere the walk never looked, perhaps outside the
     * public folder.
     */
    public async describe(publicFile: PublicFile): Promise<LocalFileDescription>
    {
        const description = await publicFile.file.describe();

        if (description.outcome === "missing")
        {
            return description;
        }

        // The walk recorded the path through the folder's real path, so
        // following every link on it gives the same path back only when
        // no link is on it.
        const realPath = await publicFile.file.realPath();

        return realPath === publicFile.file.path ? description : { outcome: "missing" };
    }

    /**
     * Called for a request that found neither a file nor a route. Where
     * the index refreshes, and its last walk was at least a second ago,
     * the folder is walked again and `true` is returned, so the caller
     * can look the path up once more. Otherwise nothing is done.
     */
    public refreshAfterMiss(): boolean
    {
        if (this.refreshesOnMiss === false || this.publicFolderPath === null)
        {
            return false;
        }

        const walkedRecently = this.lastWalkedAtMs !== null
            && performance.now() - this.lastWalkedAtMs < PublicFileIndex.MINIMUM_REFRESH_INTERVAL_MS;

        if (walkedRecently)
        {
            return false;
        }

        this.build();

        return true;
    }

    /** The URL path of every file the index holds. */
    public urlPaths(): readonly string[]
    {
        return [...this.filesByUrlPath.keys()];
    }

    /**
     * The files of the folder at `folderRealPath`, by URL path: those the
     * main scan finds, and those under `.well-known`, scanned on its own
     * only when it is a folder and not a link, since a pattern that names
     * a folder would be followed through a link of that name. A path the
     * name rule refuses is left out and returned beside the files.
     */
    private static walk(folderRealPath: string):
        | {
            readonly outcome: "walked";
            readonly filesByUrlPath: ReadonlyMap<string, LocalFile>;
            readonly pathsRefusedByName: readonly string[];
        }
        | { readonly outcome: "changed-while-walked"; readonly reason: string }
    {
        const filesByUrlPath = new Map<string, LocalFile>();
        const pathsRefusedByName: string[] = [];
        const patterns = PublicFileIndex.isFolderAndNoLink(`${folderRealPath}/${PublicFileNameRule.WELL_KNOWN_FOLDER_NAME}`)
            ? [PublicFileIndex.EVERY_FILE_PATTERN, PublicFileIndex.WELL_KNOWN_FILE_PATTERN]
            : [PublicFileIndex.EVERY_FILE_PATTERN];

        try
        {
            for (const pattern of patterns)
            {
                for (const relativePath of new Bun.Glob(pattern).scanSync({ cwd: folderRealPath, ...PublicFileIndex.SCAN_OPTIONS }))
                {
                    if (PublicFileNameRule.isServable(relativePath) === false)
                    {
                        pathsRefusedByName.push(relativePath);
                        continue;
                    }

                    filesByUrlPath.set(`/${relativePath}`, new LocalFile(`${folderRealPath}/${relativePath}`));
                }
            }
        }
        catch (scanError)
        {
            if (PublicFileIndex.isNoSuchPathError(scanError))
            {
                return { outcome: "changed-while-walked", reason: String(scanError) };
            }

            throw scanError;
        }

        return { outcome: "walked", filesByUrlPath: filesByUrlPath, pathsRefusedByName: pathsRefusedByName };
    }

    /**
     * The real path of the folder at `folderPath`, every link on the way
     * followed, or `null` when nothing is there or what is there is no
     * folder.
     */
    private static realPathOfFolder(folderPath: string): string | null
    {
        try
        {
            const realPath = realpathSync(folderPath);

            return statSync(realPath).isDirectory() ? realPath : null;
        }
        catch (resolveError)
        {
            if (PublicFileIndex.isNoSuchPathError(resolveError))
            {
                return null;
            }

            throw resolveError;
        }
    }

    /** Whether `path` is a folder, read as itself, so a link to a folder is not one. */
    private static isFolderAndNoLink(path: string): boolean
    {
        try
        {
            return lstatSync(path).isDirectory();
        }
        catch (statusError)
        {
            if (PublicFileIndex.isNoSuchPathError(statusError))
            {
                return false;
            }

            throw statusError;
        }
    }

    /**
     * Whether `error` is the disk saying a path leads nowhere: `ENOENT`,
     * nothing at the path, or `ENOTDIR`, a name on the path that should
     * be a folder is a file. The index treats both as an answer, no
     * folder or no file there, and throws every other error, such as a
     * permission error, since that is a fault to fix rather than an
     * empty folder to serve.
     */
    private static isNoSuchPathError(error: unknown): boolean
    {
        const code = (error as { readonly code?: unknown } | null)?.code;

        return typeof code === "string" && PublicFileIndex.NO_SUCH_PATH_CODES.has(code);
    }

    /**
     * A request path with each segment percent-decoded, or `null` when
     * it names no file a walk could have found: it does not start with
     * a `/`, a segment is not valid percent-encoding, or a segment
     * decodes to text holding a `/` or a NUL, which no file name holds.
     */
    private static decodeRequestPath(requestPath: string): string | null
    {
        if (requestPath.startsWith("/") === false)
        {
            return null;
        }

        if (requestPath.includes("%") === false)
        {
            return requestPath.includes("\0") ? null : requestPath;
        }

        const decodedSegments: string[] = [];

        for (const segment of requestPath.split("/"))
        {
            const decodedSegment = PublicFileIndex.decodeSegment(segment);

            if (decodedSegment === null || decodedSegment.includes("/") || decodedSegment.includes("\0"))
            {
                return null;
            }

            decodedSegments.push(decodedSegment);
        }

        return decodedSegments.join("/");
    }

    private static decodeSegment(segment: string): string | null
    {
        try
        {
            return decodeURIComponent(segment);
        }
        catch (decodeError)
        {
            // decodeURIComponent throws URIError for a sequence that is not
            // valid percent-encoded UTF-8. Such a path names no file.
            if (decodeError instanceof URIError)
            {
                return null;
            }

            throw decodeError;
        }
    }
}
