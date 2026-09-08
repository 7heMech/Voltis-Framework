import { BootCheckMode } from "@voltis/modules/Database/Types/BootCheckMode";
import { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
import { ConnectionSideConfigMerger } from "@voltis/modules/Database/Internal/ConnectionSideConfigMerger";
import { ConnectionTargetDescriber } from "@voltis/modules/Database/Internal/ConnectionTargetDescriber";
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

const DEFAULT_BOOT_CHECK_TIMEOUT_MS = 3_000;

/**
 * The boot-time liveness check: one short-lived connection per
 * configured connection side, running `select version()` under the
 * configured budget. It reports — the outcomes land on the
 * `DatabaseManager` for the serve-time status box, and every result
 * is logged on the `Database` channel (successes at info, failures at
 * warn, so non-serve boots still surface trouble through their
 * console floor) — but it never decides: whether an unreachable
 * connection aborts the boot is `bootCheck` policy, owned by the
 * framework module.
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

            return {
                connectionName,
                side,
                status: "connected",
                serverVersion: probeResult.serverVersion,
                isEncrypted: probeResult.isEncrypted,
                durationMs: Math.round(performance.now() - startedAtMs),
                failureDetail: null,
            };
        }
        catch (probeFailure)
        {
            return {
                connectionName,
                side,
                status: "unreachable",
                serverVersion: null,
                isEncrypted: null,
                durationMs: Math.round(performance.now() - startedAtMs),
                failureDetail: probeFailure instanceof Error ? probeFailure.message : String(probeFailure),
            };
        }
    }

    private async pingTarget(target: ResolvedConnectionTarget): Promise<{
        readonly serverVersion: string;
        readonly isEncrypted: boolean;
    }>
    {
        const probeConnection = await this.dependencies.driver.connect(target);

        try
        {
            const versionResult = await probeConnection.execute({ text: "select version()", parameters: [] });
            const versionBanner = String(versionResult.rows.at(0)?.version ?? "unknown");

            return {
                serverVersion: DatabaseBootChecker.shortenVersionBanner(versionBanner),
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
                    { error: closeFailure instanceof Error ? closeFailure.message : String(closeFailure) }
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
}
