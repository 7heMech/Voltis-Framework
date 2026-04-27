export class ConfigSetError extends Error
{
    public readonly key: string;
    public readonly blockedPath: string;

    public constructor(key: string, blockedPath: string)
    {
        super(
            `Cannot set config key '${key}' because '${blockedPath}' already contains a non-object value. ` +
            `Pass { overwrite: true } to replace it.`
        );
        this.name = "ConfigSetError";
        this.key = key;
        this.blockedPath = blockedPath;
    }
}
