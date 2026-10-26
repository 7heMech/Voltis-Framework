import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareContract } from "@voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";
import { UnitOfWorkGateway } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkGateway";
import type { TransactionalOptions } from "@voltis/modules/Database/Orm/Types/TransactionalOptions";
import type {
    BoundMiddlewareReference,
    MiddlewareClass,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

// Drops the first element of a tuple type.
type DropFirst<Tuple extends readonly unknown[]> =
    Tuple extends readonly [unknown, ...infer Rest] ? Rest : never;

// Extracts the params beyond (context, next) from a middleware's handle() signature.
// Parameters with default values appear as optional in the resulting tuple, so
// Middleware.with() does not require them when the subclass provides defaults.
type MiddlewareParams<MiddlewareType extends Middleware> =
    DropFirst<DropFirst<Parameters<MiddlewareType['handle']>>>;

export abstract class Middleware implements MiddlewareContract
{
    // The rest parameter allows concrete subclasses to declare typed extra params
    // (required or with defaults) without a TypeScript override error. The runner
    // always calls handle(context, next) — params are spread in by MiddlewareResolver
    // when a BoundMiddlewareReference produced by with() is dispatched.
    public abstract handle(
        context: Context,
        next: MiddlewareNext,
        ...params: unknown[]
    ): HttpResponse | Promise<HttpResponse>;

    // Creates a BoundMiddlewareReference that carries this class + the given params.
    // TypeScript infers the allowed param types from the concrete subclass's handle()
    // signature (everything after context and next). Params with default values in
    // handle() appear as optional here, so with() does not need to be called for them.
    //
    // Usage:
    //   ThrottleMiddleware.with(60, '1m')   — both required params supplied
    //   ThrottleMiddleware.with(60)         — second param uses its default
    //   SessionMiddleware                   — no params, with() is never needed
    public static with<MiddlewareType extends Middleware>(
        this: MiddlewareClass<MiddlewareType>,
        ...params: MiddlewareParams<MiddlewareType>
    ): BoundMiddlewareReference<MiddlewareType>
    {
        return { middlewareClass: this, params };
    }

    /**
     * Writes everything this request has staged, whichever repository
     * staged it — a lone statement on its own, more in one transaction,
     * and inside a transaction you opened, as a savepoint scope of it —
     * and refuses before any SQL what it cannot write. The callbacks
     * queued with `afterCommit()` run once the writes stand, or after
     * the COMMIT of the transaction around it. Outside any request scope
     * it does nothing; once the request has ended, it is refused.
     */
    protected async commit(): Promise<void>
    {
        await UnitOfWorkGateway.commit();
    }

    /**
     * Runs `work` in a database transaction — on `options.connection`,
     * or the default connection — that commits when `work` returns and
     * rolls back when it throws. It writes nothing staged by itself:
     * staged writes reach the transaction through a `commit()` inside
     * `work`, which flushes into it, and is refused for writes on another
     * connection. `options` takes the transaction options, `retries`
     * among them, and an `afterCommit` callback that receives what `work`
     * returned and runs once, after the outermost COMMIT. Outside any
     * request scope the transaction still runs: the commits inside it do
     * nothing, and staging is refused.
     */
    protected async transactional<ResultType>(
        work: () => Promise<ResultType>,
        options?: TransactionalOptions<ResultType>
    ): Promise<ResultType>
    {
        return await UnitOfWorkGateway.transactional(work, options);
    }

    /**
     * Drops this request's staged writes, and the callbacks waiting for
     * its next commit, without writing anything; the objects it loaded
     * stay tracked. Outside any request scope it does nothing.
     */
    protected discard(): void
    {
        UnitOfWorkGateway.discard();
    }

    /**
     * Queues `callback` to run once the next `commit()` stands — after
     * the real COMMIT when a transaction surrounds it. Queued inside a
     * transaction, it is dropped if a rollback undoes the work that
     * queued it first. Refused outside any request scope, where no
     * commit would ever run it.
     */
    protected afterCommit(callback: () => void | Promise<void>): void
    {
        UnitOfWorkGateway.afterCommit(callback);
    }

    /**
     * Drops the identity map, so a loop over a large table holds only the
     * batch it is on: a row read again builds a new object, and an object
     * the loop keeps still commits as an UPDATE when staged again.
     * Refused while writes are staged — `commit()` or `discard()` them
     * first. Outside any request scope it does nothing.
     */
    protected clear(): void
    {
        UnitOfWorkGateway.clear();
    }
}
