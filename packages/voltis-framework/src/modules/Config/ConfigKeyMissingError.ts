export class ConfigKeyMissingError extends Error
{
    public readonly key: string;

    public constructor(key: string)
    {
        super(`Config key '${key}' is missing and has no default value.`);
        this.name = "ConfigKeyMissingError";
        this.key = key;
    }
}
