import { InvalidPackageManifestError } from "./Errors/InvalidPackageManifestError";
import { PackageEntryPoints } from "./PackageEntryPoints";

/**
 * The `package.json` of the published package, made from the one the
 * repository commits.
 *
 * The committed manifest names one source file for each entry point,
 * which is all the repository needs: its own type-checks read the
 * source. The published package also holds declaration files, and an
 * application's type-check must be sent to them. So the published
 * manifest differs from the committed one in these fields and in no
 * other:
 *
 * - `exports` and `imports`: each path names its declaration, as
 *   `types`, before its source file, as `default`. A type-check takes
 *   `types`. Bun and a bundler take `default`.
 * - `types`: the declaration of the package's `.` export.
 * - `files`: the declarations folder is added.
 *
 * The committed manifest must hold none of this. With `types` entries
 * committed, a declarations folder left behind in the repository would
 * be read by the repository's own type-checks in place of the source.
 */
export class ReleaseManifest
{
    /** Where a published package holds its declarations, as a path from the package folder. */
    public static readonly DECLARATIONS_FOLDER_NAME: string = "dist/types";

    public static fromCommitted(committedManifest: unknown): Record<string, unknown>
    {
        if (typeof committedManifest !== "object" || committedManifest === null || Array.isArray(committedManifest))
        {
            throw new InvalidPackageManifestError("package.json", "the manifest is not an object.");
        }

        const committedFields: Record<string, unknown> = { ...committedManifest };

        if (Object.hasOwn(committedFields, "types"))
        {
            throw new InvalidPackageManifestError(
                "types",
                "the committed manifest must not name declarations. The published manifest is given its 'types' field here."
            );
        }

        // Reading the entry points refuses a committed manifest whose
        // `exports` or `imports` already hold conditions.
        const entryPoints = PackageEntryPoints.fromManifest(committedFields);
        const publishedFiles = ReleaseManifest.readFilesList(committedFields);

        return {
            ...committedFields,
            types: entryPoints.rootDeclarationIn(ReleaseManifest.DECLARATIONS_FOLDER_NAME),
            imports: entryPoints.conditionalImportsIn(ReleaseManifest.DECLARATIONS_FOLDER_NAME),
            exports: entryPoints.conditionalExportsIn(ReleaseManifest.DECLARATIONS_FOLDER_NAME),
            files: [...publishedFiles, ReleaseManifest.DECLARATIONS_FOLDER_NAME],
        };
    }

    private static readFilesList(committedFields: Record<string, unknown>): readonly string[]
    {
        const listedPaths = committedFields["files"];

        if (ReleaseManifest.isListOfPaths(listedPaths) === false)
        {
            throw new InvalidPackageManifestError(
                "files",
                "the committed manifest has no 'files' list, so nothing says which files are published."
            );
        }

        if (listedPaths.includes(ReleaseManifest.DECLARATIONS_FOLDER_NAME))
        {
            throw new InvalidPackageManifestError(
                "files",
                `the committed list already holds '${ReleaseManifest.DECLARATIONS_FOLDER_NAME}', which only the published manifest names.`
            );
        }

        return listedPaths;
    }

    private static isListOfPaths(candidate: unknown): candidate is readonly string[]
    {
        return Array.isArray(candidate)
            && candidate.length > 0
            && candidate.every((listedPath) => typeof listedPath === "string" && listedPath.length > 0);
    }
}
