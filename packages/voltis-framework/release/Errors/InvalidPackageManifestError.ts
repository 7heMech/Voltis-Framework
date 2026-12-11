/**
 * A `package.json` the release tooling cannot publish from, for a
 * reason other than one of its entry points: a field the published
 * manifest is built from is missing or has the wrong shape.
 */
export class InvalidPackageManifestError extends Error
{
    public static readonly displayName: string = "InvalidPackageManifestError";

    public readonly fieldName: string;

    public constructor(fieldName: string, reason: string)
    {
        super(`The package.json field '${fieldName}' cannot be published from: ${reason}`);
        this.name = "InvalidPackageManifestError";
        this.fieldName = fieldName;
    }
}
