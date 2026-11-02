import { describe, expect, test } from "bun:test";

import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestOwnedObjectError } from "@voltis/modules/Database/Errors/RequestOwnedObjectError";
import { PersistenceRegistry } from "@voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import { RollbackJournal } from "@voltis/modules/Database/Orm/UnitOfWork/RollbackJournal";
import { ScopeEndReporter } from "@voltis/modules/Database/Orm/UnitOfWork/ScopeEndReporter";
import { UnitOfWorkSettings } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { UnitOfWorkState } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { runInEndingTestRequestScope, runInTestRequestScope } from "@voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { TransactionSession } from "@voltis/modules/Database/Transactions/TransactionSession";
import type { TransactionRollbackListener } from "@voltis/modules/Database/Types/TransactionRollbackListener";

/**
 * The journal's undo for a transaction itself, which
 * `recordForTransaction()` takes: registered as the transaction's own
 * rollback listener, never one a savepoint scope's rollback runs, and
 * run as `record()`'s undos are, with the ownership check lifted and
 * only while the request lives. A journal for a commit that stands once
 * it returns records nothing. What the unit of work registers this way,
 * and what a rollback then lets go of, is covered by the retried
 * attempts suite.
 */

/**
 * Stands in for a transaction session: the journal calls only its two
 * rollback-listener registrations, which this records by kind, for a
 * case to run when it chooses.
 */
class ListenerRecordingSession
{
    public readonly scopedListeners: TransactionRollbackListener[] = [];
    public readonly transactionListeners: TransactionRollbackListener[] = [];

    public registerRollbackListener(listener: TransactionRollbackListener): void
    {
        this.scopedListeners.push(listener);
    }

    public registerTransactionRollbackListener(listener: TransactionRollbackListener): void
    {
        this.transactionListeners.push(listener);
    }

    public asSession(): TransactionSession
    {
        // Typed as a session for the journal's signature: it carries the
        // two members the journal calls, and nothing else is read.
        return this as unknown as TransactionSession;
    }

    public runTransactionListeners(): void
    {
        for (const transactionListener of this.transactionListeners)
        {
            transactionListener();
        }
    }
}

const settings = UnitOfWorkSettings.fromConfig(undefined, undefined, false);

/** A unit of work over `store`, as a request that is its own scope holds one. */
function stateOver(store: RequestScopedInstanceStore): UnitOfWorkState
{
    return UnitOfWorkState.forStore(store, store, new PersistenceRegistry(), new ScopeEndReporter(settings), settings);
}

/** The unit of work of the request the calling code runs in. */
function stateOfCurrentRequest(): UnitOfWorkState
{
    return stateOver(RequestScope.requireFrame().requestScopedInstanceStore);
}

describe("RollbackJournal.recordForTransaction()", () => {
    test("registers the undo as the transaction's own rollback listener, never one a scope of its work owns, and runs the undo when that listener runs", () => {
        runInTestRequestScope(() =>
        {
            const session = new ListenerRecordingSession();
            let undoRuns = 0;

            RollbackJournal.forTransaction(session.asSession(), stateOfCurrentRequest()).recordForTransaction(() =>
            {
                undoRuns += 1;
            });

            expect([session.scopedListeners.length, session.transactionListeners.length, undoRuns]).toEqual([0, 1, 0]);

            session.runTransactionListeners();

            expect(undoRuns).toBe(1);
        });
    });

    test("runs the undo with the ownership check lifted, so a rollback run from another request's frame may read the objects the request owns", async () => {
        const session = new ListenerRecordingSession();
        const bodiesTheUndoRead: string[] = [];

        await runInTestRequestScope(async () =>
        {
            const state = stateOfCurrentRequest();
            const ownedNote = state.own({ body: "held by its request" }, null);

            RollbackJournal.forTransaction(session.asSession(), state).recordForTransaction(() =>
            {
                bodiesTheUndoRead.push(ownedNote.body);
            });

            // A frame with no parent is a request of its own.
            await runInTestRequestScope(async () =>
            {
                expect(FailureCapture.thrown(() => ownedNote.body, RequestOwnedObjectError).reason).toBe("other-request");

                session.runTransactionListeners();
            });
        });

        expect(bodiesTheUndoRead).toEqual(["held by its request"]);
    });

    test("does nothing once the request has ended, when no code may read what the undo would put back", async () => {
        const session = new ListenerRecordingSession();
        let undoRuns = 0;

        await runInEndingTestRequestScope(async (store) =>
        {
            RollbackJournal.forTransaction(session.asSession(), stateOver(store)).recordForTransaction(() =>
            {
                undoRuns += 1;
            });
        });

        session.runTransactionListeners();

        expect(session.transactionListeners).toHaveLength(1);
        expect(undoRuns).toBe(0);
    });

    test("a journal for a commit that stands once it returns records nothing, and never runs the undo", () => {
        runInTestRequestScope(() =>
        {
            let undoRuns = 0;

            expect(() => RollbackJournal.forStandingCommit(stateOfCurrentRequest()).recordForTransaction(() =>
            {
                undoRuns += 1;
            })).not.toThrow();
            expect(undoRuns).toBe(0);
        });
    });
});
