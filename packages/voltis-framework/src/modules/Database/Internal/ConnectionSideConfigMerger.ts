import { SessionResetMode } from "#voltis/modules/Database/Types/SessionResetMode";
import { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import type {
    ConnectionSideConfig,
    DatabaseConnectionConfig,
    DatabasePoolConfig,
} from "#voltis/modules/Database/Config/DatabaseConfig";
import type { ResolvedPoolConfig } from "#voltis/modules/Database/Types/ResolvedPoolConfig";

/**
 * The single owner of "what does one SIDE of a connection entry
 * actually look like": the entry's base target fields with the side's
 * overrides applied field-for-field, `pool` merged per setting (a side
 * that overrides only `max` keeps the entry's other pool numbers),
 * and — for a read side with several replica `hosts` — one host
 * chosen at random per call, which is what routes each new physical
 * connection to a potentially different replica.
 *
 * Both the pools' connection factories and the boot checker resolve
 * targets through this class, so the merge semantics cannot drift
 * between the two.
 */
export class ConnectionSideConfigMerger
{
    public static readonly POOL_DEFAULTS: ResolvedPoolConfig = {
        min: 0,
        max: 10,
        acquireTimeoutMs: 10_000,
        idleTimeoutSeconds: 60,
        maxLifetimeSeconds: 1_800,
        validatePingAfterIdleSeconds: 60,
        resetSessionOnRelease: SessionResetMode.Auto,
    };

    /**
     * The sides an entry exposes: always `write` (the base fields
     * alone are the write side when no split is declared), plus
     * `read` when a read side is configured.
     */
    public static configuredSides(entry: DatabaseConnectionConfig): readonly ConnectionSide[]
    {
        return entry.read === undefined
            ? [ConnectionSide.Write]
            : [ConnectionSide.Write, ConnectionSide.Read];
    }

    /**
     * The merged target fields for one side. A read side with `hosts`
     * has one replica picked at random on EVERY call — callers that
     * need a fresh pick (one per physical connection) simply merge
     * again.
     */
    public static mergeForSide(entry: DatabaseConnectionConfig, side: ConnectionSide): ConnectionSideConfig
    {
        const sideOverrides = side === ConnectionSide.Read ? entry.read : entry.write;

        const mergedConfiguration: ConnectionSideConfig = {
            ...ConnectionSideConfigMerger.definedSideFields(entry),
            ...ConnectionSideConfigMerger.definedSideFields(sideOverrides),
            pool: ConnectionSideConfigMerger.mergePoolFields(entry.pool, sideOverrides?.pool),
        };

        if (side === ConnectionSide.Read && entry.read !== undefined && entry.read.hosts !== undefined)
        {
            const replicaHosts = entry.read.hosts;
            const chosenHost = replicaHosts[Math.floor(Math.random() * replicaHosts.length)];

            return { ...mergedConfiguration, host: chosenHost };
        }

        return mergedConfiguration;
    }

    /** The side's pool numbers with every unset setting defaulted. */
    public static resolvePoolConfig(entry: DatabaseConnectionConfig, side: ConnectionSide): ResolvedPoolConfig
    {
        const sideOverrides = side === ConnectionSide.Read ? entry.read : entry.write;

        return {
            ...ConnectionSideConfigMerger.POOL_DEFAULTS,
            ...ConnectionSideConfigMerger.mergePoolFields(entry.pool, sideOverrides?.pool),
        };
    }

    /**
     * The target fields a side may override, with `undefined` values
     * dropped — a plain spread would let an override's absent keys
     * overwrite base values with `undefined`.
     */
    private static definedSideFields(configuration: ConnectionSideConfig | undefined): ConnectionSideConfig
    {
        if (configuration === undefined)
        {
            return {};
        }

        const sideFields: Record<string, unknown> = {};

        for (const fieldName of [
            "url",
            "host",
            "port",
            "database",
            "username",
            "password",
            "ssl",
            "applicationName",
            "searchPath",
            "statementTimeoutMs",
        ] as const)
        {
            if (configuration[fieldName] !== undefined)
            {
                sideFields[fieldName] = configuration[fieldName];
            }
        }

        return sideFields as ConnectionSideConfig;
    }

    private static mergePoolFields(
        basePool: DatabasePoolConfig | undefined,
        sidePool: DatabasePoolConfig | undefined
    ): DatabasePoolConfig
    {
        const mergedPool: Record<string, number | string> = {};

        for (const poolSource of [basePool, sidePool])
        {
            if (poolSource === undefined)
            {
                continue;
            }

            for (const [settingName, settingValue] of Object.entries(poolSource))
            {
                if (settingValue !== undefined)
                {
                    mergedPool[settingName] = settingValue;
                }
            }
        }

        return mergedPool as DatabasePoolConfig;
    }
}
