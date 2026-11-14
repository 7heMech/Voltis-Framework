import { StandaloneConnection } from "@voltis/modules/Database/Standalone/StandaloneConnection";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { Instant } from "@voltis/modules/DateTime/Instant";
import type { LeaseRenewer } from "@voltis/modules/Queue/Drivers/LeaseRenewer";
import { LeaseRenewalUnconfirmedError } from "@voltis/modules/Queue/Errors/LeaseRenewalUnconfirmedError";
import type { JobLease } from "@voltis/modules/Queue/Types/JobLease";
import type { LeaseSettlement } from "@voltis/modules/Queue/Types/JobSettlement";
import type { DatabaseLeaseRenewalPlan } from "@voltis/modules/Queue/Types/LeaseRenewalPlan";

/**
 * Renews leases from a worker's lease thread over a connection of its own,
 * outside the app's pools, running the one statement the database driver
 * compiled for it. It reads the time from the system, since nothing in the
 * thread binds a clock, and a connection it finds dead is replaced at the
 * next renewal. A lease that has lapsed by the time of the renewal is not
 * renewed, and answers `lease-lost`, as `renewLease()` does on the main
 * thread. A renewal whose changed rows the database did not count is
 * refused with `LeaseRenewalUnconfirmedError`, which the thread reports as a
 * failed renewal, never as a lost lease.
 */
export class DatabaseLeaseRenewer implements LeaseRenewer
{
    public static readonly displayName: string = "DatabaseLeaseRenewer";

    private connection: StandaloneConnection | null = null;

    public constructor(
        private readonly plan: DatabaseLeaseRenewalPlan,
        private readonly leaseMs: number
    ) {}

    /** Opens the connection, so a thread that cannot reach the database says so at once. */
    public async open(): Promise<void>
    {
        await this.usableConnection();
    }

    public async renew(lease: JobLease): Promise<LeaseSettlement>
    {
        const connection = await this.usableConnection();
        const changedCount = await connection.execute({
            text: this.plan.statementText,
            parameters: this.parametersFor(lease),
        });

        if (changedCount === null)
        {
            throw new LeaseRenewalUnconfirmedError(lease.jobId);
        }

        return changedCount === 1 ? "settled" : "lease-lost";
    }

    public async close(): Promise<void>
    {
        const connection = this.connection;

        this.connection = null;

        if (connection !== null)
        {
            await connection.close();
        }
    }

    private async usableConnection(): Promise<StandaloneConnection>
    {
        if (this.connection !== null && this.connection.isUsable)
        {
            return this.connection;
        }

        this.connection = await StandaloneConnection.open(this.plan.connection);

        return this.connection;
    }

    private parametersFor(lease: JobLease): readonly DatabaseValue[]
    {
        const renewedAt = Instant.now();
        const reservedUntil = renewedAt.plus(Duration.ofMilliseconds(this.leaseMs));

        return Array.from({ length: this.plan.parameterCount }, (_, parameterIndex): DatabaseValue =>
        {
            switch (parameterIndex)
            {
                case this.plan.jobIdParameterIndex:
                    return lease.jobId;
                case this.plan.workerIdParameterIndex:
                    return lease.workerId;
                case this.plan.reservedUntilParameterIndex:
                    return reservedUntil;
                case this.plan.renewedAtParameterIndex:
                    return renewedAt;
                default:
                    throw new Error(
                        `The lease renewal statement binds a parameter at position ${parameterIndex + 1} ` +
                        "that its plan does not name."
                    );
            }
        });
    }
}
