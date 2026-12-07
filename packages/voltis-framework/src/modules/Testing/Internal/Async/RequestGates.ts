import { afterEach } from "bun:test";

/** One closed gate: what opens it, how many requests wait at it, and the cases waiting for that many. */
type ClosedGate = {
    readonly opened: Promise<void>;
    readonly open: () => void;
    waitingCount: number;
    readonly watchers: Set<GateWatcher>;
};

/** A case waiting until `count` requests are held at a gate. */
type GateWatcher = {
    readonly count: number;
    readonly notify: () => void;
};

/**
 * Named points a fixture app's route waits at until a case opens them,
 * so a live case can hold one request at an exact step while another
 * request of the same session runs, and run a race in the order it
 * names rather than by a lucky timing.
 *
 * A route of a fixture app booted in the case's own process calls
 * `waitAt()`; the case waits with `heldAt()` until as many requests as
 * it named are held there, sends what it races them with, and lets
 * them go on with `open()`. The fixture and the case reach one set of
 * gates because a composed app resolves `@voltis/*` to the framework's
 * own source, which the case imports too. A gate is not shared with an
 * app run as a process of its own, such as a minified build.
 *
 * Every wait is bounded, and `installTeardown()` opens every gate after
 * each case, so a case that fails never leaves a request held, which
 * would keep its app from shutting down.
 */
export class RequestGates
{
    public static readonly displayName: string = "RequestGates";

    /** How long `heldAt()` waits for its requests when a case names no limit. */
    public static readonly HOLD_WAIT_MS: number = 5_000;

    private static readonly closedGates: Map<string, ClosedGate> = new Map();

    /**
     * For a fixture's route: waits at the gate named `gateName` until a
     * case opens it. The gate is closed when the first request arrives
     * at it.
     */
    public static async waitAt(gateName: string): Promise<void>
    {
        const gate = RequestGates.closedGateNamed(gateName);

        gate.waitingCount += 1;
        RequestGates.notifyWatchersOf(gate);

        await gate.opened;
    }

    /**
     * For a case: resolves once `count` requests are waiting at the gate
     * named `gateName`. Fails naming the gate and the count after
     * `ceilingMs`.
     */
    public static async heldAt(gateName: string, count: number = 1, ceilingMs: number = RequestGates.HOLD_WAIT_MS): Promise<void>
    {
        const gate = RequestGates.closedGateNamed(gateName);

        if (gate.waitingCount >= count)
        {
            return;
        }

        await new Promise<void>((resolve, reject) =>
        {
            const watcher: GateWatcher = {
                count: count,
                notify: () =>
                {
                    clearTimeout(ceilingTimer);
                    resolve();
                },
            };
            const ceilingTimer = setTimeout(() =>
            {
                gate.watchers.delete(watcher);
                reject(new Error(
                    `RequestGates: ${count} request(s) were not held at the gate "${gateName}" within ${ceilingMs} ms; ${gate.waitingCount} were.`
                ));
            }, ceilingMs);

            gate.watchers.add(watcher);
        });
    }

    /**
     * Lets every request waiting at the gate named `gateName` go on. The
     * gate is forgotten, so the next request to reach that name waits at
     * a new, closed gate. Opening a gate no request waits at fails loud:
     * a case that opened it too early would otherwise leave the request
     * that arrives later held until the case's teardown.
     */
    public static open(gateName: string): void
    {
        const gate = RequestGates.closedGates.get(gateName);

        if (gate === undefined || gate.waitingCount === 0)
        {
            throw new Error(`RequestGates: no request waits at the gate "${gateName}", so there is nothing to open.`);
        }

        RequestGates.closedGates.delete(gateName);
        gate.open();
    }

    /**
     * Opens every gate and forgets it, and stops every case's wait for a
     * gate, so nothing a case closed outlives it.
     */
    public static openEvery(): void
    {
        for (const gate of RequestGates.closedGates.values())
        {
            for (const watcher of gate.watchers)
            {
                watcher.notify();
            }

            gate.open();
        }

        RequestGates.closedGates.clear();
    }

    /**
     * Registers `openEvery()` after each case in the enclosing
     * `describe`. Register it before `LiveApp.installTeardown()`: Bun
     * runs `afterEach` hooks in the order they were registered, and an
     * app shuts down only once its held requests have gone on.
     */
    public static installTeardown(): void
    {
        afterEach(() =>
        {
            RequestGates.openEvery();
        });
    }

    private static closedGateNamed(gateName: string): ClosedGate
    {
        const existingGate = RequestGates.closedGates.get(gateName);

        if (existingGate !== undefined)
        {
            return existingGate;
        }

        const { promise: opened, resolve: openGate } = Promise.withResolvers<void>();
        const gate: ClosedGate = { opened: opened, open: openGate, waitingCount: 0, watchers: new Set() };

        RequestGates.closedGates.set(gateName, gate);

        return gate;
    }

    private static notifyWatchersOf(gate: ClosedGate): void
    {
        for (const watcher of gate.watchers)
        {
            if (gate.waitingCount >= watcher.count)
            {
                gate.watchers.delete(watcher);
                watcher.notify();
            }
        }
    }
}
