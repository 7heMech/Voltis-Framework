import { ProcessSignaller } from "#voltis/modules/Server/Instance/ProcessSignaller";

/**
 * How a scripted process lives, and how it answers the signals sent to it:
 *
 * - `dead-from-the-start`: never alive.
 * - `dies-on-terminate`: alive until it is sent SIGTERM.
 * - `dies-on-kill`: alive through SIGTERM, until it is sent SIGKILL.
 * - `always-alive`: alive whatever it is sent, as a process another user
 *   owns, or one stuck in the kernel, can seem.
 */
export type ScriptedProcessLiveness = "dead-from-the-start" | "dies-on-terminate" | "dies-on-kill" | "always-alive";

/** One scripted process. */
export type ScriptedProcess = {
    readonly liveness: ScriptedProcessLiveness;

    /** `already-gone` makes `terminate()` report an undelivered signal (the ESRCH shape) instead of delivering it. */
    readonly terminateResult?: "delivered" | "already-gone";

    /** What `terminate()` throws, as a signal the process may not be sent (EPERM) is. */
    readonly terminateThrows?: Error;

    /** What `kill()` throws. */
    readonly killThrows?: Error;
};

/**
 * A `ProcessSignaller` that signals no real process: each pid a test
 * scripts lives and answers signals as its script says, every other pid
 * is not alive, and every liveness check and signal is recorded, so a
 * test pins exactly which signals were sent, to which pid and how often.
 * The server's and the queue's stop and start engines take it where they
 * take a signaller.
 */
export class ScriptedProcessSignaller extends ProcessSignaller
{
    public static override readonly displayName: string = "ScriptedProcessSignaller";

    /** The pids `terminate()` was called for, in order. */
    public readonly terminatedPids: number[] = [];

    /** The pids `kill()` was called for, in order. */
    public readonly killedPids: number[] = [];

    /** The pids `isAlive()` was asked about, in order. */
    public readonly alivenessCheckedPids: number[] = [];

    private readonly scripts: Map<number, ScriptedProcess> = new Map();
    private readonly alivePids: Set<number> = new Set();

    /** Scripts `pid`, replacing any script it had, and starts its life afresh. */
    public script(pid: number, scriptedProcess: ScriptedProcess): this
    {
        this.scripts.set(pid, scriptedProcess);

        if (scriptedProcess.liveness === "dead-from-the-start")
        {
            this.alivePids.delete(pid);
        }
        else
        {
            this.alivePids.add(pid);
        }

        return this;
    }

    /** Ends `pid`'s life now, whatever its script says, as a process that exits on its own does. */
    public markDead(pid: number): void
    {
        this.alivePids.delete(pid);
    }

    public override isAlive(pid: number): boolean
    {
        this.alivenessCheckedPids.push(pid);

        return this.alivePids.has(pid);
    }

    public override terminate(pid: number): boolean
    {
        this.terminatedPids.push(pid);

        const scriptedProcess = this.scripts.get(pid);

        if (scriptedProcess?.terminateThrows !== undefined)
        {
            throw scriptedProcess.terminateThrows;
        }

        if (scriptedProcess === undefined || this.alivePids.has(pid) === false || scriptedProcess.terminateResult === "already-gone")
        {
            return false;
        }

        if (scriptedProcess.liveness === "dies-on-terminate")
        {
            this.alivePids.delete(pid);
        }

        return true;
    }

    public override kill(pid: number): boolean
    {
        this.killedPids.push(pid);

        const scriptedProcess = this.scripts.get(pid);

        if (scriptedProcess?.killThrows !== undefined)
        {
            throw scriptedProcess.killThrows;
        }

        if (scriptedProcess === undefined || this.alivePids.has(pid) === false)
        {
            return false;
        }

        if (scriptedProcess.liveness === "dies-on-terminate" || scriptedProcess.liveness === "dies-on-kill")
        {
            this.alivePids.delete(pid);
        }

        return true;
    }
}
