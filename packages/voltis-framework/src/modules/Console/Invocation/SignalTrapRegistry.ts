import type { TrappableSignal } from "@voltis/modules/Console/Types/TrappableSignal";

type InstalledTrapListener = {
    readonly signal: TrappableSignal;
    readonly listener: () => void;
};

/**
 * Per-invocation bookkeeping for `Command.trap()`. Listeners register
 * against the process when a command traps a signal, and the invoker
 * disposes the registry once `handle()` settles — so listeners never
 * leak across invocations in a long-lived process (programmatic
 * `kernel.call()` chains, or a future REPL).
 */
export class SignalTrapRegistry
{
    public static readonly displayName: string = "SignalTrapRegistry";

    private readonly installedListeners: InstalledTrapListener[] = [];

    public trap(
        signals: TrappableSignal | readonly TrappableSignal[],
        handler: (signal: TrappableSignal) => void
    ): void
    {
        const signalList = typeof signals === "string" ? [signals] : signals;

        for (const signal of signalList)
        {
            const listener = (): void => {
                handler(signal);
            };

            process.on(signal, listener);
            this.installedListeners.push({ signal: signal, listener: listener });
        }
    }

    public dispose(): void
    {
        for (const installed of this.installedListeners)
        {
            process.removeListener(installed.signal, installed.listener);
        }

        this.installedListeners.length = 0;
    }
}
