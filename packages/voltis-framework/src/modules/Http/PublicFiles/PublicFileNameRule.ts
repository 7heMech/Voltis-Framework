/**
 * Which paths inside the public folder may be served, by their names
 * alone: none with a file or folder name that starts with a dot, apart
 * from what sits in a `.well-known` folder directly inside the public
 * folder, where the rule holds again for every name below it.
 *
 * The public file index scans the folder with options that already
 * leave such names out. This rule is checked over every path the scan
 * returns as well, so leaving out `.env`, `.git/` and the like never
 * rests on the scanner alone.
 */
export class PublicFileNameRule
{
    public static readonly displayName: string = "PublicFileNameRule";

    /** The one folder whose name starts with a dot that may be served, and only directly inside the public folder. */
    public static readonly WELL_KNOWN_FOLDER_NAME: string = ".well-known";

    /**
     * Whether `relativePath`, a file's path inside the public folder
     * with its names joined by `/` and no leading `/`, may be served.
     * An empty path, an empty name, and a `.well-known` with nothing
     * under it, which would be a file of that name, may not.
     */
    public static isServable(relativePath: string): boolean
    {
        const names = relativePath.split("/");

        if (names.some((name) => name === ""))
        {
            return false;
        }

        const isUnderWellKnown = names.length > 1 && names[0] === PublicFileNameRule.WELL_KNOWN_FOLDER_NAME;
        const namesToCheck = isUnderWellKnown ? names.slice(1) : names;

        return namesToCheck.every((name) => name.startsWith(".") === false);
    }
}
