export class EnvAccessError extends Error
{
    public readonly variableName: string;

    public constructor(variableName: string)
    {
        super(
            `env('${variableName}') was called outside the config-loading phase. ` +
            `env() can only be used inside config/*.ts files and env.schema.ts. ` +
            `Use config() to read configuration values at runtime.`
        );
        this.name = "EnvAccessError";
        this.variableName = variableName;
    }
}
