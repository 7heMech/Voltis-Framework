import { AsyncLocalStorage } from "node:async_hooks";

import type { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";

/**
 * The storage box lives on `globalThis` so every bundle copy shares ONE
 * `AsyncLocalStorage` instance — a transaction entered through one copy
 * must be observed by a query path reading through another. The full
 * cross-bundle rationale is documented once, on `GlobalServiceSlot`.
 */
const TRANSACTION_SCOPE_STORAGE_KEY = Symbol.for("voltis.framework.TransactionScope.storage");

/**
 * What the calling code's async context holds: its sessions, keyed by
 * connection name, and the settled sessions a transaction of its own has
 * since taken the place of, which the map no longer shows.
 */
type TransactionScopeState = {
    readonly sessions: ReadonlyMap<string, TransactionSession>;
    readonly replacedSettledSessions: readonly TransactionSession[];
};

type TransactionScopeStorageBox = {
    readonly storage: AsyncLocalStorage<TransactionScopeState>;
};

/**
 * The ambient carrier for active transactions — the `RequestScope`
 * shape, applied to the database. The runner enters a transaction by
 * running the callback under a map extended with its session, keyed by
 * CONNECTION NAME; every query path on `DatabaseConnection` consults
 * the map first, so `db()`, `DB.*`, and injected connections inside
 * the callback's async graph join the transaction with no handle
 * threading. A transaction on a different connection name extends the
 * map further (independent physical transactions, no cross-connection
 * coordination); a nested call on the SAME name never re-enters the
 * scope — it becomes a savepoint scope on the mapped session.
 *
 * Scoping is the callback's async SUBTREE, deliberately not the
 * request: request-wide ambient state would leak a transaction into
 * `Promise.all` siblings running outside it. This is why the carrier
 * is its own ALS rather than `DatabaseRequestState`.
 *
 * Deliberately absent from `FrameworkGlobalsReset`: the storage box
 * holds only the ALS instance, no binding state — outside a run it
 * reads empty, and scopes die with the async graphs that created
 * them — so there is nothing a boot-isolation sweep could leak, and
 * deleting the key mid-run would sever live transactions from their
 * readers.
 */
export abstract class TransactionScope
{
    public static readonly displayName: string = "TransactionScope";

    private static readonly OUTSIDE_EVERY_TRANSACTION: TransactionScopeState = {
        sessions: new Map(),
        replacedSettledSessions: [],
    };

    /**
     * Run `callback` with `session` ambient for its connection name.
     * The callback's return value (promise included) passes through
     * unchanged, and thrown errors propagate unaltered. The map keeps
     * the order the calling code entered its transactions in: a
     * connection entered again — its earlier transaction settled, as
     * only then is a new one opened on it — moves to the end with its
     * new session, and the settled session it replaces is kept aside,
     * so `settledSessionLeftRunningBy()` still finds it.
     */
    public static runWithSession<ReturnType>(
        connectionName: string,
        session: TransactionSession,
        callback: () => ReturnType
    ): ReturnType
    {
        const currentState = TransactionScope.currentState();
        const replacedSession = currentState.sessions.get(connectionName);
        const extendedMap = new Map(currentState.sessions);

        extendedMap.delete(connectionName);
        extendedMap.set(connectionName, session);

        const replacedSettledSessions = replacedSession !== undefined && replacedSession.isSettled
            ? [...currentState.replacedSettledSessions, replacedSession]
            : currentState.replacedSettledSessions;

        return TransactionScope.readStorage().run(
            { sessions: extendedMap, replacedSettledSessions: replacedSettledSessions },
            callback
        );
    }

    /**
     * A settled transaction the calling code was left running by — work
     * a transaction started and did not await, which goes on after that
     * transaction settles — or `null` for code no settled transaction
     * left running. Found even when that work has since opened a
     * transaction of its own, on another connection or on the same one,
     * whose session takes the settled one's place in the map. Of several,
     * the innermost one the map holds, else the last one replaced.
     */
    public static settledSessionLeftRunningBy(): TransactionSession | null
    {
        const currentState = TransactionScope.currentState();
        const settledInMap = [...currentState.sessions.values()].filter((session) => session.isSettled).at(-1);

        return settledInMap ?? currentState.replacedSettledSessions.at(-1) ?? null;
    }

    /**
     * The session the calling code runs in for a connection name,
     * settled or not — `null` outside any scope and for other connection
     * names. Work a transaction started and did not await keeps running
     * in its session after it settles: a statement such work issues
     * falls back to pooled work (`activeSessionFor()`), while the unit of
     * work refuses a change it makes.
     */
    public static sessionFor(connectionName: string): TransactionSession | null
    {
        return TransactionScope.currentMap().get(connectionName) ?? null;
    }

    /**
     * The innermost session the calling code runs in, on any connection,
     * settled or not — `null` outside every transaction: the one it
     * entered last.
     */
    public static innermostSession(): TransactionSession | null
    {
        return [...TransactionScope.currentMap().values()].at(-1) ?? null;
    }

    /**
     * The ACTIVE session for a connection name — `null` outside any
     * scope, for other connection names, and for a session that has
     * already settled: a lazy consumer outliving its transaction must
     * fall back to ordinary pooled work, never execute against a
     * connection the pool has moved on.
     */
    public static activeSessionFor(connectionName: string): TransactionSession | null
    {
        const ambientSession = TransactionScope.currentMap().get(connectionName) ?? null;

        if (ambientSession === null || ambientSession.isSettled)
        {
            return null;
        }

        return ambientSession;
    }

    /**
     * The innermost active session the calling code runs in, on any
     * connection — `null` outside every transaction. A transaction the
     * calling code enters extends the map with its session last, so the
     * innermost is the last one still unsettled.
     */
    public static innermostActiveSession(): TransactionSession | null
    {
        const activeSessions = [...TransactionScope.currentMap().values()].filter((session) => session.isSettled === false);

        return activeSessions.at(-1) ?? null;
    }

    public static currentMap(): ReadonlyMap<string, TransactionSession>
    {
        return TransactionScope.currentState().sessions;
    }

    private static currentState(): TransactionScopeState
    {
        return TransactionScope.readStorage().getStore() ?? TransactionScope.OUTSIDE_EVERY_TRANSACTION;
    }

    private static readStorage(): AsyncLocalStorage<TransactionScopeState>
    {
        const globalRecord = globalThis as Record<PropertyKey, unknown>;
        const existingBox = globalRecord[TRANSACTION_SCOPE_STORAGE_KEY] as TransactionScopeStorageBox | undefined;

        if (existingBox !== undefined)
        {
            return existingBox.storage;
        }

        const freshBox: TransactionScopeStorageBox = {
            storage: new AsyncLocalStorage<TransactionScopeState>(),
        };

        globalRecord[TRANSACTION_SCOPE_STORAGE_KEY] = freshBox;

        return freshBox.storage;
    }
}
