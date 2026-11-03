import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { UnitOfWorkUnavailableError } from "@voltis/modules/Database/Errors/UnitOfWorkUnavailableError";
import { getGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import type { CommitOptions } from "@voltis/modules/Database/Orm/Types/CommitOptions";
import type { TransactionalOptions } from "@voltis/modules/Database/Orm/Types/TransactionalOptions";
import type { TransactionHook } from "@voltis/modules/Database/Types/TransactionHook";
import { EventDispatchGateway } from "@voltis/modules/Events/EventDispatchGateway";

/**
 * The seam for the commit methods of the application's base classes:
 * `commit()`, `transactional()`, `discard()`, `afterCommit()` and
 * `clear()`, one line each on `Service`, `Handler`, `Controller`,
 * `Middleware`, `Command`, `Listener` and `Subscriber`. Not a facade — no binding, no helper, no
 * container registration — and it reaches the engine through the
 * Database module's slot because two of those bases have no wiring
 * path: the container reads only a class's own constructor, so a
 * base's dependencies would never reach its subclasses.
 *
 * Http, Console and Application are its importers, and the Database
 * module already reaches Http and Console at runtime, so its own
 * runtime imports stop at the slot accessor, the request scope, one
 * error class and the Events module's dispatch seam: anything heavier
 * would close an import cycle.
 *
 * Code outside any request scope never touches the slot: there,
 * `discard()` and `clear()` do nothing, `commit()` writes nothing and
 * dispatches the events declared on it at once, through the Events
 * module's seam, and `afterCommit()` is refused, even in a unit test
 * that booted nothing. `transactional()` reaches the engine wherever
 * it runs, since it opens a transaction.
 */
export class UnitOfWorkGateway
{
    public static readonly displayName: string = "UnitOfWorkGateway";

    public static async commit(options?: CommitOptions): Promise<void>
    {
        if (UnitOfWorkGateway.isOutsideAnyScope())
        {
            await UnitOfWorkGateway.dispatchDeclaredEvents(options?.events);

            return;
        }

        await getGlobalUnitOfWorkEngine().commit(options);
    }

    public static async transactional<ResultType>(
        work: () => Promise<ResultType>,
        options?: TransactionalOptions<ResultType>
    ): Promise<ResultType>
    {
        return await getGlobalUnitOfWorkEngine().transactional(work, options);
    }

    public static discard(): void
    {
        if (UnitOfWorkGateway.isOutsideAnyScope())
        {
            return;
        }

        getGlobalUnitOfWorkEngine().discard();
    }

    public static afterCommit(callback: TransactionHook): void
    {
        if (UnitOfWorkGateway.isOutsideAnyScope())
        {
            throw new UnitOfWorkUnavailableError("no-scope", "afterCommit()");
        }

        getGlobalUnitOfWorkEngine().afterCommit(callback);
    }

    public static clear(): void
    {
        if (UnitOfWorkGateway.isOutsideAnyScope())
        {
            return;
        }

        getGlobalUnitOfWorkEngine().clear();
    }

    /**
     * A commit outside any request scope writes nothing, since nothing
     * can have been staged, so the events declared on it are dispatched
     * at once, as `dispatch()` would: to nobody when no application has
     * booted, as in a handler's unit test.
     */
    private static async dispatchDeclaredEvents(declaredEvents: CommitOptions["events"]): Promise<void>
    {
        if (declaredEvents === undefined)
        {
            return;
        }

        const events = typeof declaredEvents === "function" ? declaredEvents() : declaredEvents;

        for (const event of events)
        {
            await EventDispatchGateway.dispatch(event);
        }
    }

    /**
     * No frame at all. A frame whose scope has ended still counts as a
     * scope, so the engine can refuse the late call.
     */
    private static isOutsideAnyScope(): boolean
    {
        return RequestScope.currentFrame() === null;
    }
}
