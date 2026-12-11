/**
 * A `package.json` entry point the release tooling cannot give a
 * declaration file: its target is not one `.ts` file under `src/`, or
 * the manifest does not hold the entries the tooling reads.
 */
export class UnsupportedEntryPointError extends Error
{
    public static readonly displayName: string = "UnsupportedEntryPointError";

    public readonly entryPoint: string;

    public constructor(entryPoint: string, reason: string)
    {
        super(`The package.json entry point '${entryPoint}' cannot be given a declaration file: ${reason}`);
        this.name = "UnsupportedEntryPointError";
        this.entryPoint = entryPoint;
    }
}
