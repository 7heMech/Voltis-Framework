import { LoggerError } from "#voltis/modules/Logging/Errors/LoggerError";

/**
 * The request paths `logging.requests.exclude` leaves out of the request
 * log. An entry takes one of two forms:
 *
 * - a whole path, such as `/health`, which leaves out a request whose
 *   path is exactly that;
 * - a folder followed by `/*`, such as `/build/*`, which leaves out every
 *   request whose path starts with `/build/`, however deep. It does not
 *   match `/build` itself, or `/builder`.
 *
 * Nothing else is a pattern. An entry that does not start with `/`, or
 * that holds a `*` anywhere but as that final `/*`, is refused when the
 * list is read, so a pattern the list cannot express fails the boot
 * and is never an entry that matches no request.
 */
export class RequestLogExclusions
{
    private static readonly FOLDER_SUFFIX = "/*";

    private readonly wholePaths: ReadonlySet<string>;
    private readonly folderPrefixes: readonly string[];

    public constructor(entries: readonly string[])
    {
        const wholePaths = new Set<string>();
        const folderPrefixes: string[] = [];

        for (const entry of entries)
        {
            RequestLogExclusions.assertEntryIsValid(entry);

            if (entry.endsWith(RequestLogExclusions.FOLDER_SUFFIX))
            {
                // "/build/*" is kept as "/build/", the text every path in
                // the folder starts with.
                folderPrefixes.push(entry.slice(0, -1));
            }
            else
            {
                wholePaths.add(entry);
            }
        }

        this.wholePaths = wholePaths;
        this.folderPrefixes = folderPrefixes;
    }

    /** Whether a request for `requestPath` is left out of the request log. */
    public excludes(requestPath: string): boolean
    {
        if (this.wholePaths.has(requestPath))
        {
            return true;
        }

        return this.folderPrefixes.some((folderPrefix) => requestPath.startsWith(folderPrefix));
    }

    private static assertEntryIsValid(entry: unknown): asserts entry is string
    {
        if (typeof entry !== "string" || entry.startsWith("/") === false)
        {
            throw new LoggerError(
                `logging.requests.exclude holds ${RequestLogExclusions.describe(entry)}, which is not a request path. ` +
                "Each entry is a path starting with \"/\", such as \"/health\", or a folder followed by \"/*\", " +
                "such as \"/build/*\"."
            );
        }

        const firstWildcardIndex = entry.indexOf("*");
        const hasNoWildcard = firstWildcardIndex === -1;
        const wildcardIsTheFolderSuffix = firstWildcardIndex === entry.length - 1
            && entry.endsWith(RequestLogExclusions.FOLDER_SUFFIX);

        if (hasNoWildcard === false && wildcardIsTheFolderSuffix === false)
        {
            throw new LoggerError(
                `logging.requests.exclude holds ${RequestLogExclusions.describe(entry)}, whose "*" is not a final "/*". ` +
                "An entry is a whole path, such as \"/health\", or a folder followed by \"/*\", such as \"/build/*\", " +
                "which leaves out every path under that folder. No other pattern is read."
            );
        }
    }

    private static describe(entry: unknown): string
    {
        return typeof entry === "string" ? JSON.stringify(entry) : `a value of type ${typeof entry}`;
    }
}
