import { EventEmitter } from "node:events";
import { MessageChannel } from "node:worker_threads";

import type { ExitCode } from "#voltis/modules/Console/Types/ExitCode";
import { LeaseThread } from "#voltis/modules/Queue/Worker/LeaseThread";
import type { LeaseThreadTimer, LeaseThreadTimers } from "#voltis/modules/Queue/Worker/Types/LeaseThreadDependencies";
import type { LeaseThreadHandle } from "#voltis/modules/Queue/Worker/Types/LeaseThreadHandle";
import type {
    LeaseThreadInstruction,
    LeaseThreadReport,
    LeaseThreadStart,
} from "#voltis/modules/Queue/Worker/Types/LeaseThreadMessage";
import type { ScriptedLeaseRenewer } from "#voltis/modules/Testing/Internal/Queue/ScriptedLeaseRenewer";

/** How a thread run in-process dies, as a real one does: with an error, or an exit of its own. */
export type InProcessThreadDeath =
    | { readonly kind: "error"; readonly message: string }
    | { readonly kind: "exit"; readonly exitCode: number };

/** What an in-process thread is built from. */
export type InProcessLeaseThreadParts = {
    readonly start: LeaseThreadStart;
    readonly renewer: ScriptedLeaseRenewer;
    readonly timers: LeaseThreadTimers;

    /** Whether the thread stays silent, never opening its renewer or reporting ready. */
    readonly isSilent: boolean;
};

/**
 * A worker's lease thread run in-process: a real `LeaseThread`, over one
 * side of a `MessageChannel`, with a scripted renewer, timers the test
 * drives, and a process control that records the line before a kill and
 * the kill itself, rather than end the test runner. The other side of the
 * channel is a handle a `LeaseKeeper` takes as it takes a `Worker`: it
 * hears the thread's reports, and an `exit` once the thread has finished,
 * after every report the thread sent.
 *
 * A test can make the thread die as a real one can, with an error or an
 * exit of its own. A dead thread's timers are cancelled, so it renews
 * nothing more, as a thread that is gone renews nothing.
 */
export class InProcessLeaseThread extends EventEmitter implements LeaseThreadHandle
{
    public static readonly displayName: string = "InProcessLeaseThread";

    /** What the worker's main thread sent, in order. */
    public readonly instructions: LeaseThreadInstruction[] = [];

    /** Every report the thread sent, in order. */
    public readonly reports: LeaseThreadReport[] = [];

    /** The lines the thread wrote before a kill, in order. */
    public readonly lastLines: string[] = [];

    /** Resolves with the thread's exit code once it has finished, or `null` for a silent thread. */
    public readonly exited: Promise<ExitCode | null>;

    private readonly channel: MessageChannel = new MessageChannel();
    private readonly armedByThread: Set<LeaseThreadTimer> = new Set();
    private killCount: number = 0;
    private hasDied: boolean = false;
    private isUnrefCalled: boolean = false;

    public constructor(public readonly parts: InProcessLeaseThreadParts)
    {
        super();

        this.channel.port1.on("message", (report: LeaseThreadReport) =>
        {
            this.reports.push(report);
            this.emit("message", report);
        });

        if (parts.isSilent)
        {
            this.exited = Promise.resolve(null);

            return;
        }

        const thread = new LeaseThread({
            leaseMs: parts.start.leaseMs,
            blockedThreadGraceMs: parts.start.blockedThreadGraceMs,
            port: this.channel.port2,
            renewer: parts.renewer,
            timers: this.timersOwnedByThread(parts.timers),
            processControl: {
                writeLastLine: (line) =>
                {
                    this.lastLines.push(line);
                },
                killProcess: () =>
                {
                    this.killCount += 1;
                },
            },
        });

        this.exited = thread.run().then(async (exitCode) =>
        {
            await InProcessLeaseThread.afterPendingReports();

            if (this.hasDied === false)
            {
                this.emit("exit", exitCode);
            }

            return exitCode;
        });
    }

    /** How many times the thread tried to kill its process. */
    public get kills(): number
    {
        return this.killCount;
    }

    /** Whether the worker let the process end without the thread, as a worker always does once it is started. */
    public get isUnrefed(): boolean
    {
        return this.isUnrefCalled;
    }

    /** The instructions of `type` the worker sent, in order. */
    public instructionsOf<TypeName extends LeaseThreadInstruction["type"]>(
        type: TypeName
    ): readonly Extract<LeaseThreadInstruction, { readonly type: TypeName }>[]
    {
        return this.instructions.filter(
            (instruction): instruction is Extract<LeaseThreadInstruction, { readonly type: TypeName }> =>
                instruction.type === type
        );
    }

    public postMessage(instruction: LeaseThreadInstruction): void
    {
        this.instructions.push(instruction);

        if (this.hasDied === false)
        {
            this.channel.port1.postMessage(instruction);
        }
    }

    public unref(): void
    {
        this.isUnrefCalled = true;
    }

    /**
     * Makes the thread die as `death` says: its timers are cancelled and its
     * port closed, so it renews and hears nothing more, then the worker
     * hears the error or the exit.
     */
    public die(death: InProcessThreadDeath): void
    {
        this.hasDied = true;

        for (const armedTimer of this.armedByThread)
        {
            armedTimer.cancel();
        }

        this.channel.port2.close();

        if (death.kind === "error")
        {
            this.emit("error", new Error(death.message));
        }
        else
        {
            this.emit("exit", death.exitCode);
        }
    }

    /**
     * Lets every message posted between the two sides arrive: a report the
     * thread sent, and an instruction the worker sent.
     */
    public static async afterPendingReports(): Promise<void>
    {
        for (let turn = 0; turn < 5; turn += 1)
        {
            await new Promise<void>((resolve) =>
            {
                setImmediate(resolve);
            });
        }
    }

    /** The test's timers, through which this thread's own are tracked, so its death cancels them. */
    private timersOwnedByThread(timers: LeaseThreadTimers): LeaseThreadTimers
    {
        const track = (armedTimer: LeaseThreadTimer): LeaseThreadTimer =>
        {
            this.armedByThread.add(armedTimer);

            return armedTimer;
        };

        return {
            now: () =>
            {
                return timers.now();
            },
            repeat: (intervalMs, onTick) =>
            {
                return track(timers.repeat(intervalMs, onTick));
            },
            once: (delayMs, onDue) =>
            {
                return track(timers.once(delayMs, onDue));
            },
        };
    }
}
