import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { ControllerExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/ControllerExceptionHandler";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { BadRequestException } from "@voltis/modules/Http/Exceptions/BadRequestException";
import { UnauthorisedException } from "@voltis/modules/Http/Exceptions/UnauthorisedException";
import { ForbiddenException } from "@voltis/modules/Http/Exceptions/ForbiddenException";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import { ConflictException } from "@voltis/modules/Http/Exceptions/ConflictException";
import { GoneException } from "@voltis/modules/Http/Exceptions/GoneException";
import { TooManyRequestsException } from "@voltis/modules/Http/Exceptions/TooManyRequestsException";
import { UnsupportedMediaTypeException } from "@voltis/modules/Http/Exceptions/UnsupportedMediaTypeException";
import { ServiceUnavailableException } from "@voltis/modules/Http/Exceptions/ServiceUnavailableException";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { UnitOfWorkGateway } from "@voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkGateway";
import type { TransactionalOptions } from "@voltis/modules/Database/Orm/Types/TransactionalOptions";
import type { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

export type ControllerExceptionHandlerConstructor = ServiceConstructor<ControllerExceptionHandler>;

export abstract class Controller
{
    protected static exceptionHandler?: ControllerExceptionHandlerConstructor;

    /**
     * Abort the request with any HTTP status code.
     *
     * Always produces `code: "http_exception"` in the JSON response body
     * regardless of which status code is passed. This is intentional —
     * `abort()` is a generic escape hatch. If the client needs a
     * meaningful machine-readable `code` field, throw the specific
     * exception class instead (e.g. `throw new ForbiddenException()` gives
     * `code: "forbidden"`).
     */
    protected abort(status: HttpStatus, message?: string): never
    {
        throw new HttpException(status, "http_exception", message);
    }

    protected notFound(message?: string): never
    {
        throw new NotFoundException(message);
    }

    protected badRequest(message?: string): never
    {
        throw new BadRequestException(message);
    }

    protected unauthorised(message?: string): never
    {
        throw new UnauthorisedException(message);
    }

    protected forbidden(message?: string): never
    {
        throw new ForbiddenException(message);
    }

    protected conflict(message?: string): never
    {
        throw new ConflictException(message);
    }

    protected gone(message?: string): never
    {
        throw new GoneException(message);
    }

    protected unsupportedMediaType(mediaType?: string, message?: string): never
    {
        throw new UnsupportedMediaTypeException(mediaType ?? null, message);
    }

    protected tooManyRequests(retryAfter?: number, message?: string): never
    {
        throw new TooManyRequestsException(retryAfter ?? null, message);
    }

    protected serviceUnavailable(retryAfter?: number, message?: string): never
    {
        throw new ServiceUnavailableException(retryAfter ?? null, message);
    }

    protected validationFailed(errors: Record<string, string[]>, message?: string): never
    {
        throw new ValidationException(errors, message);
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
