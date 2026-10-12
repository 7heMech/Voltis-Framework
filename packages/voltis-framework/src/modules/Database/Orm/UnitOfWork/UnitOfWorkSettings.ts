import type { DatabaseOrmConfig } from "@voltis/modules/Database/Config/DatabaseConfig";

/**
 * The `database.orm` settings, with their defaults applied, plus whether
 * the app runs in production — read once at boot, after
 * `DatabaseConfigValidator` has judged the block.
 */
export class UnitOfWorkSettings
{
    public static readonly displayName: string = "UnitOfWorkSettings";

    public static readonly DEFAULT_TRACKED_OBJECT_WARNING_THRESHOLD: number = 10_000;
    public static readonly DEFAULT_WARN_UNSTAGED_CHANGES_IN_PRODUCTION: boolean = false;

    /**
     * How many objects one request scope may track before the tracking
     * warning fires outside production; `null` turns the warning off.
     *
     * TODO: read by the tracking warning, which lands with the
     * repositories' chunk() release.
     */
    public readonly trackedObjectWarningThreshold: number | null;

    public readonly warnUnstagedChangesInProduction: boolean;
    public readonly isProductionEnvironment: boolean;

    private constructor(
        trackedObjectWarningThreshold: number | null,
        warnUnstagedChangesInProduction: boolean,
        isProductionEnvironment: boolean
    )
    {
        this.trackedObjectWarningThreshold = trackedObjectWarningThreshold;
        this.warnUnstagedChangesInProduction = warnUnstagedChangesInProduction;
        this.isProductionEnvironment = isProductionEnvironment;
    }

    public static fromConfig(ormConfig: DatabaseOrmConfig | undefined, isProductionEnvironment: boolean): UnitOfWorkSettings
    {
        const configuredThreshold = ormConfig?.trackedObjectWarningThreshold;

        return new UnitOfWorkSettings(
            configuredThreshold === undefined ? UnitOfWorkSettings.DEFAULT_TRACKED_OBJECT_WARNING_THRESHOLD : configuredThreshold,
            ormConfig?.warnUnstagedChangesInProduction ?? UnitOfWorkSettings.DEFAULT_WARN_UNSTAGED_CHANGES_IN_PRODUCTION,
            isProductionEnvironment
        );
    }

    /**
     * Whether the request-end report looks for tracked objects changed
     * but never staged: always outside production, and in production
     * when `warnUnstagedChangesInProduction` asks for it, since the check
     * costs one comparison per tracked object.
     */
    public get reportsUnstagedChanges(): boolean
    {
        return this.isProductionEnvironment === false || this.warnUnstagedChangesInProduction;
    }
}
