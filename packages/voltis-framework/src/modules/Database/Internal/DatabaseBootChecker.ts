import { BootCheckMode } from "@voltis/modules/Database/Types/BootCheckMode";
import { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
import { ConnectionSideConfigMerger } from "@voltis/modules/Database/Internal/ConnectionSideConfigMerger";
import { ConnectionTargetDescriber } from "@voltis/modules/Database/Internal/ConnectionTargetDescriber";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { BootCheckOutcome, BootCheckReport } from "@voltis/modules/Database/Types/BootCheckReport";
import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DatabaseDriver } from "@voltis/modules/Database/Drivers/DatabaseDriver";
import type { ResolvedConnectionTarget } from "@voltis/modules/Database/Types/ResolvedConnectionTarget";

type DatabaseBootCheckerDependencies = {
    readonly databaseConfig: DatabaseConfigShape;
    readonly driver: DatabaseDriver;
    readonly fallbackApplicationName: string;
    readonly isProductionEnvironment: boolean;
};

/** What one probe learnt from the server it reached. */
type ProbeResult = {
    readonly serverVersion: string;
    readonly serverVersionNum: number | null;
    readonly isEncrypted: boolean;
};

const DEFAULT_BOOT_CHECK_TIMEOUT_MS = 3_000;

/**
 * The boot-time liveness check: one short-lived connection per
 * configured connection side, running one probe statement under the
 * configured budget — `version()` for the banner and
 * `server_version_num` for the version floor. It reports — the
 * outcomes land on the `DatabaseManager` for the serve-time status
 * box, and every result is logged on the `Database` channel
 * (successes at info, failures at warn, so non-serve boots still
 * surface trouble through their console floor) — but it never
 * decides: whether an unreachable connection aborts the boot is
 * `bootCheck` policy, owned by the framework module. The version
 * floor is the one verdict that is not policy: a server below
 * `MINIMUM_SERVER_VERSION_NUM` — or one whose version cannot be read
 * — is `unsupported`, and the module aborts on it in every mode.
 *
 * The probe deliberately opens its own throwaway connection rather
 * than warming a pool: boot cost stays one round-trip per side, and
 * an unreachable database leaves no half-built pool state behind. A
 * probe that outlives its timeout still cleans itself up — the late
 * connection closes itself when it finally settles.
 *
 * In production, a connection that answered over a PLAINTEXT link is
 * flagged with a warning — visibility, never friction: the boot
 * continues regardless of mode.
 */
export class DatabaseBootChecker
{
    /** PostgreSQL 18.0 as `server_version_num` — the one place the floor is stated. */
    public static readonly MINIMUM_SERVER_VERSION_NUM: number = 180000;

    /** What the one probe statement asks: the banner for people, the numeric version for the floor. */
    private static readonly PROBE_TEXT: string = "select version() as version, current_setting('server_version_num') as version_num";

    public constructor(private readonly dependencies: DatabaseBootCheckerDependencies) {}

    public async checkConfiguredConnections(): Promise<BootCheckReport>
    {
        const databaseConfig = this.dependencies.databaseConfig;
        const configuredConnectionNames = Object.keys(databaseConfig.connections);

        if (databaseConfig.default === null && configuredConnectionNames.length === 0)
        {
            log().channel("Database").info("No database configured — 'database.default' is null.");

            return { kind: "not-configured" };
        }

        if (databaseConfig.bootCheck === BootCheckMode.Off)
        {
            log().channel("Database").info(
                `Database boot check is off — unchecked connection(s): ${configuredConnectionNames.join(", ")}.`
            );

            return { kind: "check-off", connectionNames: configuredConnectionNames };
        }

        const outcomes: BootCheckOutcome[] = [];

        for (const connectionName of configuredConnectionNames)
        {
            const entry = databaseConfig.connections[connectionName];

            for (const side of ConnectionSideConfigMerger.configuredSides(entry))
            {
                const outcome = await this.probeSide(connectionName, side);
                this.reportOutcome(outcome);
                outcomes.push(outcome);
            }
        }

        return { kind: "checked", outcomes };
    }

    private async probeSide(connectionName: string, side: ConnectionSide): Promise<BootCheckOutcome>
    {
        const entry = this.dependencies.databaseConfig.connections[connectionName];
        const timeoutMs = this.dependencies.databaseConfig.bootCheckTimeoutMs ?? DEFAULT_BOOT_CHECK_TIMEOUT_MS;
        const startedAtMs = performance.now();

        try
        {
            const target = this.dependencies.driver.resolveTarget({
                connectionName,
                side,
                configuration: ConnectionSideConfigMerger.mergeForSide(entry, side),
                fallbackApplicationName: this.dependencies.fallbackApplicationName,
                // The probe's own deadline, mirrored down to the driver
                // so a stalled handshake dies with the race instead of
                // running on to the OS connect timeout behind it.
                connectTimeoutMs: timeoutMs,
            });

            const probeResult = await this.raceAgainstTimeout(this.pingTarget(target), timeoutMs, target);
            const durationMs = Math.round(performance.now() - startedAtMs);
            const meetsFloor = probeResult.serverVersionNum !== null
                && probeResult.serverVersionNum >= DatabaseBootChecker.MINIMUM_SERVER_VERSION_NUM;

            return {
                connectionName,
                side,
                status: meetsFloor ? "connected" : "unsupported",
                serverVersion: probeResult.serverVersion,
                serverVersionNum: probeResult.serverVersionNum,
                isEncrypted: probeResult.isEncrypted,
                durationMs,
                failureDetail: meetsFloor ? null : DatabaseBootChecker.describeUnsupported(probeResult),
            };
        }
        catch (probeFailure)
        {
            return {
                connectionName,
                side,
                status: "unreachable",
                serverVersion: null,
                serverVersionNum: null,
                isEncrypted: null,
                durationMs: Math.round(performance.now() - startedAtMs),
                failureDetail: ThrownValueDescriber.messageOf(probeFailure),
            };
        }
    }

    private async pingTarget(target: ResolvedConnectionTarget): Promise<ProbeResult>
    {
        const probeConnection = await this.dependencies.driver.connect(target);

        try
        {
            const versionResult = await probeConnection.execute({ text: DatabaseBootChecker.PROBE_TEXT, parameters: [] });
            const probeRow = versionResult.rows.at(0);
            const versionBanner = String(probeRow?.version ?? "unknown");

            return {
                serverVersion: DatabaseBootChecker.shortenVersionBanner(versionBanner),
                serverVersionNum: DatabaseBootChecker.parseServerVersionNum(probeRow?.version_num),
                isEncrypted: probeConnection.isEncrypted(),
            };
        }
        finally
        {
            try
            {
                await probeConnection.close();
            }
            catch (closeFailure)
            {
                // The probe already answered; a close that had to be
                // forced past its deadline says something about the
                // socket, not about reachability — reported, never
                // allowed to overturn the probe's own result.
                log().channel("Database").warn(
                    `Closing the boot-check probe connection to ${ConnectionTargetDescriber.describeTarget(target)} was forced.`,
                    { error: ThrownValueDescriber.messageOf(closeFailure) }
                );
            }
        }
    }

    /**
     * Bounds the probe. The losing probe stays fully handled — its
     * settle handlers are attached before the race begins, and its own
     * connect-ping-close flow closes whatever it opened — so a late
     * arrival can neither leak a socket nor float a rejection.
     */
    private raceAgainstTimeout<ProbeResult>(
        probe: Promise<ProbeResult>,
        timeoutMs: number,
        target: ResolvedConnectionTarget
    ): Promise<ProbeResult>
    {
        return new Promise<ProbeResult>((resolveRace, rejectRace) =>
        {
            const timeoutTimer = setTimeout(() =>
            {
                rejectRace(new ConnectionFailedError(
                    ConnectionTargetDescriber.describeTarget(target),
                    `the boot check timed out after ${timeoutMs}ms`
                ));
            }, timeoutMs);

            probe.then(
                (probeResult) =>
                {
                    clearTimeout(timeoutTimer);
                    resolveRace(probeResult);
                },
                (probeFailure: unknown) =>
                {
                    clearTimeout(timeoutTimer);
                    rejectRace(probeFailure);
                }
            );
        });
    }

    private reportOutcome(outcome: BootCheckOutcome): void
    {
        if (outcome.status === "unsupported")
        {
            log().channel("Database").error(
                `Database connection '${outcome.connectionName}' (${outcome.side}) is UNSUPPORTED: ` +
                `${outcome.failureDetail ?? "no detail available"}`
            );

            return;
        }

        if (outcome.status === "connected")
        {
            log().channel("Database").info(
                `Database connection '${outcome.connectionName}' (${outcome.side}) connected — ` +
                `${outcome.serverVersion ?? "unknown"} (${outcome.durationMs}ms).`
            );

            if (this.dependencies.isProductionEnvironment && outcome.isEncrypted === false)
            {
                log().channel("Database").warn(
                    `Database connection '${outcome.connectionName}' (${outcome.side}) is UNENCRYPTED ` +
                    `in production — configure 'ssl' on the connection (verify-full recommended).`
                );
            }

            return;
        }

        log().channel("Database").warn(
            `Database connection '${outcome.connectionName}' (${outcome.side}) is unreachable: ` +
            `${outcome.failureDetail ?? "no detail available"}`
        );
    }

    /** "PostgreSQL 18.6 (Ubuntu …) on aarch64 …" → "PostgreSQL 18.6". */
    private static shortenVersionBanner(versionBanner: string): string
    {
        const bannerMatch = /^\S+\s+\S+/.exec(versionBanner);

        return bannerMatch === null ? versionBanner : bannerMatch[0];
    }

    /** `server_version_num` arrives as decimal text (`180006`); anything else is no version, never a guessed one. */
    private static parseServerVersionNum(reported: unknown): number | null
    {
        if (typeof reported !== "string" || /^\d{1,9}$/.test(reported) === false)
        {
            return null;
        }

        return Number(reported);
    }

    private static describeUnsupported(probeResult: ProbeResult): string
    {
        const floor = DatabaseBootChecker.describeVersionNum(DatabaseBootChecker.MINIMUM_SERVER_VERSION_NUM);

        if (probeResult.serverVersionNum === null)
        {
            return `the server reported no parseable server_version_num (banner: ${probeResult.serverVersion}) — Voltis requires ${floor} or later`;
        }

        return `the server is ${probeResult.serverVersion} (server_version_num ${probeResult.serverVersionNum}) — Voltis requires ${floor} or later`;
    }

    /** `180000` → "PostgreSQL 18". */
    private static describeVersionNum(versionNum: number): string
    {
        return `PostgreSQL ${Math.floor(versionNum / 10_000)}`;
    }
}
