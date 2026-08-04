/**
 * The one home for OS process liveness checks and signalling. Both the
 * in-server instance guard and the `server:stop` / `server:status`
 * console commands go through this class, and everything that uses it
 * takes it by injection — so tests never signal real processes.
 */
export class ProcessSignaller
{
    public static readonly displayName: string = "ProcessSignaller";

    /**
     * Whether a process with this pid currently exists. Signal `0`
     * performs the existence check without delivering anything; `EPERM`
     * means the process exists but belongs to another user — alive for
     * our purposes — while `ESRCH` (and any other failure) means there
     * is no such process to conflict with.
     */
    public isAlive(pid: number): boolean
    {
        try
        {
            process.kill(pid, 0);
            return true;
        }
        catch (signalError)
        {
            return this.errorCodeOf(signalError) === "EPERM";
        }
    }

    /**
     * Send SIGTERM. Returns whether the signal was delivered — `false`
     * means the process was already gone (`ESRCH`), which callers treat
     * as the goal already achieved. Any other failure (e.g. `EPERM`)
     * rethrows: it is a genuine inability to signal, not an absence.
     */
    public terminate(pid: number): boolean
    {
        return this.deliverSignal(pid, "SIGTERM");
    }

    /**
     * Send SIGKILL — same delivered/already-gone/rethrow semantics as
     * {@link terminate}.
     */
    public kill(pid: number): boolean
    {
        return this.deliverSignal(pid, "SIGKILL");
    }

    private deliverSignal(pid: number, signalName: "SIGTERM" | "SIGKILL"): boolean
    {
        try
        {
            process.kill(pid, signalName);
            return true;
        }
        catch (signalError)
        {
            if (this.errorCodeOf(signalError) === "ESRCH")
            {
                return false;
            }

            throw signalError;
        }
    }

    private errorCodeOf(thrown: unknown): string | null
    {
        return (thrown as NodeJS.ErrnoException).code ?? null;
    }
}
