import { TransactionSettledError } from "#voltis/modules/Database/Errors/TransactionSettledError";
import type { TransactionPlacementOutcome } from "#voltis/modules/Database/Types/TransactionPlacementOutcome";
import { AlreadyReportedError } from "#voltis/modules/ExceptionHandling/AlreadyReportedError";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { JobProtocol } from "#voltis/modules/Job/JobProtocol";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { QueueDriver } from "#voltis/modules/Queue/Drivers/QueueDriver";
import { QueuePushInManualTransactionError } from "#voltis/modules/Queue/Errors/QueuePushInManualTransactionError";
import type { QueuedJobEnvelope } from "#voltis/modules/Queue/Types/QueuedJobEnvelope";

/**
 * Puts a job where every transaction around the call can decide its fate:
 * into a transaction it can join, straight to its driver when there is none,
 * or behind a COMMIT, so a rollback drops the job with the hook, including
 * a savepoint's rollback and a retried transaction attempt's.
 *
 * The hook places the job again when it runs, so it hops to an outer
 * transaction if one is still open. A hook has no caller to throw to, so it
 * catches everything: a failed push or sync job is reported once on the
 * `Queue` channel and goes no further, so `afterCommitHookFailure` does not
 * apply to it, and one job's failure never stops another's hook.
 *
 * TODO (VOLT-736): a job placed behind a COMMIT is pushed once the COMMIT
 * stands, so a process that dies between the two loses it. An outbox,
 * written in the transaction and drained after it, would close that window.
 */
export class JobPlacement
{
    public static readonly displayName: string = "JobPlacement";

    public constructor(
        private readonly placementFor: (connectionName: string | null) => Promise<TransactionPlacementOutcome>
    ) {}

    /** Places the job for a caller, who hears any failure as it was thrown. */
    public async place(driver: QueueDriver, envelope: QueuedJobEnvelope): Promise<void>
    {
        try
        {
            await this.placeOnce(driver, envelope);
        }
        catch (failure)
        {
            throw failure instanceof AlreadyReportedError ? failure.original : failure;
        }
    }

    private async placeOnce(driver: QueueDriver, envelope: QueuedJobEnvelope): Promise<void>
    {
        const placement = await this.placementFor(driver.transactionConnection);

        switch (placement.outcome)
        {
            case "none":
            case "joinable":
                await driver.push(envelope);

                return;
            case "after-commit":
                placement.queueHook(async () => await this.placeFromHook(driver, envelope), "queue push");

                return;
            case "settled":
                throw new TransactionSettledError(placement.connectionName, placement.settledOutcome, "queue push");
            case "manual-handle-open":
                throw new QueuePushInManualTransactionError(JobProtocol.jobNameOf(envelope.job), envelope.kind);
        }
    }

    private async placeFromHook(driver: QueueDriver, envelope: QueuedJobEnvelope): Promise<void>
    {
        try
        {
            await this.placeOnce(driver, envelope);
        }
        catch (failure)
        {
            if (failure instanceof AlreadyReportedError)
            {
                return;
            }

            log().channel("Queue").error(
                "Work queued inside a transaction could not be placed after its COMMIT, so it will not run.",
                {
                    kind: envelope.kind,
                    job: JobProtocol.jobNameOf(envelope.job),
                    jobId: envelope.id,
                    error: ThrownValueDescriber.messageOf(failure),
                }
            );
        }
    }
}
