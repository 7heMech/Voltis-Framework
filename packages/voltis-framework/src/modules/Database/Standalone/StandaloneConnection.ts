import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";
import { PostgresDriver } from "@voltis/modules/Database/Drivers/Postgres/PostgresDriver";
import { ConnectionLostError } from "@voltis/modules/Database/Errors/ConnectionLostError";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { StandaloneConnectionTarget } from "@voltis/modules/Database/Types/StandaloneConnectionTarget";

/**
 * One physical connection opened from a `StandaloneConnectionTarget`,
 * outside the pools, the container and the request scope, for framework
 * work that runs where none of them exists: a queue worker's lease thread
 * renews its job's lease through one.
 *
 * A statement goes to the driver as it was compiled. Nothing here routes,
 * opens a transaction or annotates, as for the boot check's probe, so a
 * caller hands it only statements a builder compiled for this use. It
 * never reconnects: once `isUsable` is false, the caller opens another.
 */
export class StandaloneConnection
{
    public static readonly displayName: string = "StandaloneConnection";

    private hasDied: boolean = false;

    private constructor(private readonly driverConnection: DriverConnection)
    {
        driverConnection.onDeath(() =>
        {
            this.hasDied = true;
        });
    }

    /**
     * Opens the connection, with its session fully established. Rejects
     * with the Database module's own errors when it cannot connect.
     */
    public static async open(standaloneTarget: StandaloneConnectionTarget): Promise<StandaloneConnection>
    {
        const driver = new PostgresDriver();

        return new StandaloneConnection(await driver.connect(standaloneTarget.target));
    }

    /** False once the connection has been lost: it is never usable again. */
    public get isUsable(): boolean
    {
        return this.hasDied === false;
    }

    /**
     * Runs one statement and answers how many rows it changed, or `null`
     * when the server reported no count for it, which is not the same
     * answer as `0`.
     */
    public async execute(statement: CompiledStatement): Promise<number | null>
    {
        try
        {
            const result = await this.driverConnection.execute(statement);

            return result.affectedCount;
        }
        catch (executionError)
        {
            if (executionError instanceof ConnectionLostError)
            {
                this.hasDied = true;
            }

            throw executionError;
        }
    }

    public async close(): Promise<void>
    {
        this.hasDied = true;

        await this.driverConnection.close();
    }
}
