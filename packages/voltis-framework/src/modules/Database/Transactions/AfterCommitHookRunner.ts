import { AfterCommitHookError } from "#voltis/modules/Database/Errors/AfterCommitHookError";
import { AfterCommitHookFailureMode } from "#voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { TransactionHook } from "#voltis/modules/Database/Types/TransactionHook";

/**
 * Runs after-commit hooks once the work they follow has stood: one at a
 * time, in the order they were queued, each awaited, with a failure
 * handled by the `afterCommitHookFailure` mode — `"log"` logs it and
 * runs the rest, `"throw"` stops and throws `AfterCommitHookError`. The
 * one rule set for a transaction's hooks and for the unit of work's
 * callbacks run outside a transaction.
 */
export class AfterCommitHookRunner
{
    public static readonly displayName: string = "AfterCommitHookRunner";

    /**
     * `connectionName` is the connection whose commit the hooks follow,
     * or `null` for the unit of work's callbacks after a commit that had
     * nothing to write.
     */
    public static async run(
        hooks: readonly TransactionHook[],
        failureMode: AfterCommitHookFailureMode,
        connectionName: string | null
    ): Promise<void>
    {
        for (const [hookIndex, hook] of hooks.entries())
        {
            try
            {
                await hook();
            }
            catch (hookFailure)
            {
                if (failureMode === AfterCommitHookFailureMode.Throw)
                {
                    throw new AfterCommitHookError(connectionName, hookIndex + 1, { cause: hookFailure });
                }

                AfterCommitHookRunner.reportFailure(connectionName, hookIndex + 1, hookFailure);
            }
        }
    }

    private static reportFailure(connectionName: string | null, hookPosition: number, hookFailure: unknown): void
    {
        const error = ThrownValueDescriber.messageOf(hookFailure);

        if (connectionName === null)
        {
            log().channel("Database").error(
                `An afterCommit callback (position ${hookPosition}) failed after a commit() that had nothing to ` +
                `write; remaining callbacks continue (afterCommitHookFailure: "log").`,
                { hookPosition: hookPosition, error: error }
            );

            return;
        }

        log().channel("Database").error(
            `An afterCommit hook (position ${hookPosition}) on '${connectionName}' failed — the ` +
            `commit stood; remaining hooks continue (afterCommitHookFailure: "log").`,
            { connection: connectionName, hookPosition: hookPosition, error: error }
        );
    }
}
