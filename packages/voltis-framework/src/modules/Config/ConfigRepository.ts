import { ConfigKeyMissingError } from "#voltis/modules/Config/ConfigKeyMissingError";
import { ConfigNamespaceCollisionError } from "#voltis/modules/Config/ConfigNamespaceCollisionError";
import { ConfigSetError } from "#voltis/modules/Config/ConfigSetError";
import type { ConfigTree } from "#voltis/modules/Config/Types/ConfigTree";
import { Result } from "#voltis/modules/Utilities/Result/Result";

type LookupResult =
    | { readonly found: true; readonly value: unknown }
    | { readonly found: false };

export type ConfigSetOptions = {
    readonly overwrite?: boolean;
};

// Namespaces reserved by the framework. Attempting to register any of these
// via userland config files or module config() hooks will throw a descriptive
// error at boot time rather than silently overwriting critical framework state.
const RESERVED_NAMESPACES: ReadonlySet<string> = new Set(["env"]);
const PROTOTYPE_POLLUTION_SEGMENTS: ReadonlySet<string> = new Set([
    "__proto__",
    "constructor",
    "prototype",
]);

export class ConfigRepository
{
    private readonly configTree: ConfigTree;
    private readonly registrationSources: Map<string, string>;

    public constructor()
    {
        this.configTree = {};
        this.registrationSources = new Map();
    }

    public get<ValueType = unknown>(key: string): ValueType | undefined;
    public get<ValueType = unknown>(key: string, defaultValue: ValueType): ValueType;
    public get<ValueType = unknown>(key: string, defaultValue?: ValueType): ValueType | undefined
    {
        const lookupResult = this.lookup(key);

        if (lookupResult.found)
        {
            return lookupResult.value as ValueType;
        }

        return defaultValue;
    }

    public getOrFail<ValueType = unknown>(key: string): ValueType
    {
        const lookupResult = this.lookup(key);

        if (!lookupResult.found)
        {
            throw new ConfigKeyMissingError(key);
        }

        return lookupResult.value as ValueType;
    }

    /**
     * Result-returning alternative to `getOrFail` for callers that prefer
     * to handle the missing-key case inline rather than via try/catch.
     *
     * Returns `Result.ok(value)` when the key resolves and
     * `Result.error(new ConfigKeyMissingError(key))` when it does not —
     * the same exception `getOrFail` would have thrown, so calling
     * `.unwrap()` on the result reproduces `getOrFail` exactly.
     */
    public tryGet<ValueType = unknown>(key: string): Result<ValueType, ConfigKeyMissingError>
    {
        const lookupResult = this.lookup(key);

        if (!lookupResult.found)
        {
            return Result.error(new ConfigKeyMissingError(key));
        }

        return Result.ok(lookupResult.value as ValueType);
    }

    public has(key: string): boolean
    {
        return this.lookup(key).found;
    }

    public set(key: string, value: unknown, options: ConfigSetOptions = {}): void
    {
        const segments = this.splitKeySegments(key);

        if (segments.length === 0)
        {
            throw new Error("Cannot set config with an empty key.");
        }

        this.assertKeySegmentsAreSafe(key, segments);

        const topLevelNamespace = segments[0] as string;

        if (RESERVED_NAMESPACES.has(topLevelNamespace))
        {
            throw new Error(
                `Cannot set config key '${key}' — the '${topLevelNamespace}' namespace is reserved by the Voltis framework. ` +
                `Use config('env.*') to read validated environment variables; they cannot be overwritten at runtime.`
            );
        }

        let currentNode: Record<string, unknown> = this.configTree;

        for (let segmentIndex = 0; segmentIndex < segments.length - 1; segmentIndex++)
        {
            const segment = segments[segmentIndex] as string;
            const existingChild = currentNode[segment];

            if (this.isPlainObject(existingChild))
            {
                currentNode = existingChild;
                continue;
            }

            if (existingChild !== undefined && options.overwrite !== true)
            {
                const blockedPath = segments.slice(0, segmentIndex + 1).join(".");
                throw new ConfigSetError(key, blockedPath);
            }

            const freshChild: Record<string, unknown> = {};
            currentNode[segment] = freshChild;
            currentNode = freshChild;
        }

        const lastSegment = segments[segments.length - 1] as string;
        currentNode[lastSegment] = value;
    }

    public register(namespace: string, configValue: unknown, source: string = "unknown"): void
    {
        if (namespace === "")
        {
            throw new Error("Cannot register config under an empty namespace.");
        }

        if (namespace.includes("."))
        {
            throw new Error(
                `Config namespace '${namespace}' contains a dot. ` +
                `Namespaces must be single path segments (e.g. 'app', 'database', 'calendar').`
            );
        }

        this.assertConfigSegmentIsSafe(namespace, `config namespace '${namespace}'`);

        if (RESERVED_NAMESPACES.has(namespace))
        {
            throw new Error(
                `Cannot register config namespace '${namespace}' — it is reserved by the Voltis framework. ` +
                `The 'env' namespace is used internally to store validated environment variables ` +
                `and is accessible via config('env.*'). Choose a different namespace name.`
            );
        }

        if (Object.prototype.hasOwnProperty.call(this.configTree, namespace))
        {
            const existingSource = this.registrationSources.get(namespace) ?? "unknown";
            throw new ConfigNamespaceCollisionError(namespace, existingSource);
        }

        this.registrationSources.set(namespace, source);
        this.configTree[namespace] = configValue;
    }

    // Used internally by the framework to register reserved namespaces (e.g. 'env').
    // Bypasses the reserved-namespace check that protects userland from accidentally
    // claiming those names. Do NOT call from userland code.
    public registerInternal(namespace: string, configValue: unknown): void
    {
        this.registrationSources.set(namespace, "Voltis framework");
        this.configTree[namespace] = configValue;
    }

    private lookup(key: string): LookupResult
    {
        const segments = this.splitKeySegments(key);

        if (segments.length === 0)
        {
            return { found: false };
        }

        let currentNode: unknown = this.configTree;

        for (const segment of segments)
        {
            if (!this.isPlainObject(currentNode))
            {
                return { found: false };
            }

            if (!Object.prototype.hasOwnProperty.call(currentNode, segment))
            {
                return { found: false };
            }

            currentNode = currentNode[segment];
        }

        return { found: true, value: currentNode };
    }

    private splitKeySegments(key: string): readonly string[]
    {
        if (key === "")
        {
            return [];
        }

        return key.split(".");
    }

    private assertKeySegmentsAreSafe(key: string, segments: readonly string[]): void
    {
        for (const segment of segments)
        {
            this.assertConfigSegmentIsSafe(segment, `config key '${key}'`);
        }
    }

    private assertConfigSegmentIsSafe(segment: string, sourceDescription: string): void
    {
        if (!PROTOTYPE_POLLUTION_SEGMENTS.has(segment))
        {
            return;
        }

        throw new Error(
            `Cannot use '${segment}' in ${sourceDescription}. ` +
            `This segment is reserved to prevent prototype pollution.`
        );
    }

    private isPlainObject(value: unknown): value is Record<string, unknown>
    {
        if (value === null || value === undefined)
        {
            return false;
        }

        if (typeof value !== "object")
        {
            return false;
        }

        if (Array.isArray(value))
        {
            return false;
        }

        return true;
    }
}
