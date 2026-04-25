export class ConfigNamespaceCollisionError extends Error
{
    public readonly namespace: string;
    public readonly registeredBy: string;

    public constructor(namespace: string, registeredBy: string)
    {
        super(
            `Cannot register config namespace '${namespace}' because it was already registered by ${registeredBy}. ` +
            `Top-level config namespaces must be unique.`
        );
        this.name = "ConfigNamespaceCollisionError";
        this.namespace = namespace;
        this.registeredBy = registeredBy;
    }
}
