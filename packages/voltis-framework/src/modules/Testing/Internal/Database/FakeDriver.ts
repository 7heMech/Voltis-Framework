import { FakeDriverConnection } from "#voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import { SslMode } from "#voltis/modules/Database/Types/SslMode";
import type { ConnectionTargetResolution } from "#voltis/modules/Database/Types/ConnectionTargetResolution";
import type { DatabaseDriver } from "#voltis/modules/Database/Drivers/DatabaseDriver";
import type { DriverConnection } from "#voltis/modules/Database/Drivers/DriverConnection";
import type { FakeDriverConnectionOptions } from "#voltis/modules/Testing/Internal/Database/FakeDriverConnection";
import type { ResolvedConnectionTarget } from "#voltis/modules/Database/Types/ResolvedConnectionTarget";

export type FakeDriverOptions = {
    /** Options every fake connection is built with. */
    readonly connectionOptions?: FakeDriverConnectionOptions;

    /**
     * Script each freshly opened connection (results, failures, ping
     * behaviour) before the connect resolves with it — the seam that
     * lets manager-level tests shape what their pools' connections do.
     */
    readonly configureNewConnection?: (connection: FakeDriverConnection, target: ResolvedConnectionTarget) => void;
};

/**
 * One connect held open by `deferConnects()` — the test settles it on
 * command, which is what makes timeout races and late-arrival paths
 * deterministic instead of timing-dependent.
 */
export type DeferredConnect = {
    readonly target: ResolvedConnectionTarget;

    /** Builds a fake connection through the driver's options, resolves the held connect with it, and returns it. */
    readonly resolveWithNewConnection: () => FakeDriverConnection;

    /** Rejects the held connect. */
    readonly rejectWith: (error: Error) => void;
};

/**
 * A scripted, socket-free `DatabaseDriver` — the constructor-seam
 * stand-in for `PostgresDriver` in manager, pool-owner and
 * boot-checker tests.
 *
 * `resolveTarget()` is a straight field mapping with fake defaults and
 * NO validation — URL parsing, honest-domain checks and ssl
 * normalisation are `PostgresDriver` behaviour, owned by its own
 * tests. `connect()` runs in one of three modes: immediate success
 * (the default), scripted failure (`scriptConnectFailure`), or
 * deferred (`deferConnects`), where every connect parks in
 * `pendingConnects` until the test settles it.
 */
export class FakeDriver implements DatabaseDriver
{
    private readonly connectionOptions: FakeDriverConnectionOptions;
    private readonly configureNewConnection: ((connection: FakeDriverConnection, target: ResolvedConnectionTarget) => void) | null;

    private readonly resolutionLog: ConnectionTargetResolution[] = [];
    private readonly connectionLog: FakeDriverConnection[] = [];
    private readonly deferredConnectLog: DeferredConnect[] = [];
    private connectFailure: Error | null = null;
    private isDeferringConnects = false;

    public constructor(options: FakeDriverOptions = {})
    {
        this.connectionOptions = options.connectionOptions ?? {};
        this.configureNewConnection = options.configureNewConnection ?? null;
    }

    /** Every resolution request, in call order. */
    public get recordedResolutions(): readonly ConnectionTargetResolution[]
    {
        return this.resolutionLog;
    }

    /** Every fake connection this driver has built, in creation order. */
    public get openedConnections(): readonly FakeDriverConnection[]
    {
        return this.connectionLog;
    }

    /** The connects currently held open by `deferConnects()`, in arrival order. */
    public get pendingConnects(): readonly DeferredConnect[]
    {
        return this.deferredConnectLog;
    }

    /** Make every later `connect()` reject with this error; `null` restores success. */
    public scriptConnectFailure(error: Error | null): this
    {
        this.connectFailure = error;

        return this;
    }

    /** Hold every later `connect()` unsettled until the test resolves or rejects it. */
    public deferConnects(): this
    {
        this.isDeferringConnects = true;

        return this;
    }

    public resolveTarget(resolution: ConnectionTargetResolution): ResolvedConnectionTarget
    {
        this.resolutionLog.push(resolution);

        const configuration = resolution.configuration;
        const configuredSsl = configuration.ssl;

        return {
            connectionName: resolution.connectionName,
            side: resolution.side,
            host: configuration.host ?? "fake-host",
            port: configuration.port ?? 5432,
            database: configuration.database ?? "fake_database",
            username: configuration.username ?? "fake_user",
            password: configuration.password ?? null,
            ssl: configuredSsl === undefined || configuredSsl === false || configuredSsl.mode === SslMode.Disable
                ? null
                : configuredSsl,
            applicationName: configuration.applicationName ?? resolution.fallbackApplicationName,
            searchPath: configuration.searchPath ?? null,
            statementTimeoutMs: configuration.statementTimeoutMs ?? null,
            connectTimeoutMs: resolution.connectTimeoutMs ?? null,
        };
    }

    public connect(target: ResolvedConnectionTarget): Promise<DriverConnection>
    {
        if (this.connectFailure !== null)
        {
            return Promise.reject(this.connectFailure);
        }

        if (this.isDeferringConnects)
        {
            return this.holdConnectOpen(target);
        }

        return Promise.resolve(this.buildConnection(target));
    }

    private holdConnectOpen(target: ResolvedConnectionTarget): Promise<DriverConnection>
    {
        return new Promise<DriverConnection>((resolveConnect, rejectConnect) =>
        {
            this.deferredConnectLog.push({
                target,
                resolveWithNewConnection: (): FakeDriverConnection =>
                {
                    const connection = this.buildConnection(target);
                    resolveConnect(connection);

                    return connection;
                },
                rejectWith: (error: Error): void =>
                {
                    rejectConnect(error);
                },
            });
        });
    }

    private buildConnection(target: ResolvedConnectionTarget): FakeDriverConnection
    {
        const connection = new FakeDriverConnection(this.connectionOptions);

        if (this.configureNewConnection !== null)
        {
            this.configureNewConnection(connection, target);
        }

        this.connectionLog.push(connection);

        return connection;
    }
}
