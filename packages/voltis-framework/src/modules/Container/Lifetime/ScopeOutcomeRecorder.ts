import type { ScopeFailureReason, ScopeOutcome } from "@voltis/modules/Container/Types/ScopeOutcome";

/**
 * How one request, command or job attempt's scope is ending, gathered
 * for the kernel that disposes its store. Every party that can see the
 * scope fail records it here: the kernels (their catch, an HTTP request
 * already aborted at dispatch, a throw leaving an HTTP route handler,
 * caught before any middleware can swallow it, and a job attempt that
 * threw, passed its timeout or was stopped by a shutdown), the
 * controller and command invokers (a throw the controller's or
 * command's own exception handler rendered, which the kernel never
 * sees), and a streamed response's settlement. The first failure
 * recorded wins, so the earliest cause is the one reported; with none
 * recorded, the scope completed.
 */
export class ScopeOutcomeRecorder
{
    public static readonly displayName: string = "ScopeOutcomeRecorder";

    private firstFailure: ScopeFailureReason | null = null;

    public recordFailure(reason: ScopeFailureReason): void
    {
        if (this.firstFailure === null)
        {
            this.firstFailure = reason;
        }
    }

    /** The outcome to dispose the scope with: its first recorded failure, or completed. */
    public get outcome(): ScopeOutcome
    {
        if (this.firstFailure === null)
        {
            return { outcome: "completed" };
        }

        return { outcome: "failed", reason: this.firstFailure };
    }
}
