export class ConfigNamespaceCollisionError extends Error
{
    public readonly namespace: string;

    public constructor(namespace: string)
    {
        super(
            `Cannot register config namespace '${namespace}' because it has already been registered. ` +
            `Top-level config namespaces must be unique.`
        );
        this.name = "ConfigNamespaceCollisionError";
        this.namespace = namespace;
    }
}
