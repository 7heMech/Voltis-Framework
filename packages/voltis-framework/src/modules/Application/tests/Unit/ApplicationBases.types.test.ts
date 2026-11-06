import { describe, expect, test } from "bun:test";

import { ApplicationEvent, Handler, Job, Listener, Service, Subscriber } from "@voltis/modules/Application/main";
import { Command } from "@voltis/modules/Console/Command";
import { Controller } from "@voltis/modules/Http/Controllers/Controller";
import { Middleware } from "@voltis/modules/Http/Middleware/Middleware";
import type { AggregateRepositoryContract, TransactionalOptions } from "@voltis/modules/Application/main";
import type { AggregateRepositoryContract as DeclaredContract } from "@voltis/modules/Database/Orm/Contracts/AggregateRepositoryContract";
import type { AggregateRoot } from "@voltis/modules/Domain/AggregateRoot";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareNext } from "@voltis/modules/Http/Middleware/Types/MiddlewareNext";

/**
 * How the unit-of-work methods and `dispatch()` are typed on the eight
 * bases: protected, so a class commits its own use case and announces
 * its own events, and nothing outside it can call `commit()` or
 * `dispatch()` on it; and `transactional()` carries what its work
 * returns into its result and into its `afterCommit` option. The
 * barrel exports the application layer's bases, the options type, and
 * the contract a module's aggregate repository contract extends — the
 * Database module's own declaration, so every aggregate repository
 * satisfies it.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

class ReportService extends Service
{
    public async publish(): Promise<number>
    {
        const total = await this.transactional(async () => 41, {
            retries: 2,
            afterCommit: (published) =>
            {
                const count: number = published;

                void count;
            },
        });

        this.afterCommit(async () => undefined);
        this.discard();
        this.clear();
        await this.commit();

        type _Result = [Expect<Equal<typeof total, number>>];

        const resultTyped: _Result = [true];

        void resultTyped;

        return total;
    }

    public async refusedOptions(): Promise<void>
    {
        // @ts-expect-error — the afterCommit option receives what work returned, a number here
        await this.transactional(async () => 41, { afterCommit: (published: string) => void published });
    }
}

class ReportHandler extends Handler {}

class ReportControllerDefinition extends Controller {}

class ReportMiddleware extends Middleware
{
    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return await next();
    }
}

class ReportCommand extends Command
{
    public handle(): number
    {
        return Command.SUCCESS;
    }
}

class ReportFiledEvent extends ApplicationEvent {}

class ReportListener extends Listener
{
    public async handle(event: ReportFiledEvent): Promise<void>
    {
        void event;
    }
}

class ReportSubscriber extends Subscriber {}

class ReportJob extends Job
{
    public handle(): void
    {
        // Exists only to instantiate the abstract base.
    }
}

function protectedOutside(): void
{
    // @ts-expect-error — commit() is protected: a class commits its own use case
    void new ReportService().commit();
    // @ts-expect-error — on a handler too
    void new ReportHandler().commit();
    // @ts-expect-error — on a controller
    void new ReportControllerDefinition().commit();
    // @ts-expect-error — on a middleware
    void new ReportMiddleware().commit();
    // @ts-expect-error — on a command
    void new ReportCommand().commit();
    // @ts-expect-error — on a listener
    void new ReportListener().commit();
    // @ts-expect-error — on a subscriber
    void new ReportSubscriber().commit();
    // @ts-expect-error — and on a job
    void new ReportJob().commit();
    // @ts-expect-error — transactional() is protected too
    void new ReportService().transactional(async () => 1);
    // @ts-expect-error — and discard()
    new ReportService().discard();
    // @ts-expect-error — and afterCommit()
    new ReportService().afterCommit(() => undefined);
    // @ts-expect-error — and clear()
    new ReportService().clear();
    // @ts-expect-error — dispatch() is protected: a class announces its own events
    void new ReportService().dispatch(new ReportFiledEvent());
    // @ts-expect-error — on a handler too
    void new ReportHandler().dispatch(new ReportFiledEvent());
    // @ts-expect-error — on a controller
    void new ReportControllerDefinition().dispatch(new ReportFiledEvent());
    // @ts-expect-error — on a middleware
    void new ReportMiddleware().dispatch(new ReportFiledEvent());
    // @ts-expect-error — on a command
    void new ReportCommand().dispatch(new ReportFiledEvent());
    // @ts-expect-error — on a listener
    void new ReportListener().dispatch(new ReportFiledEvent());
    // @ts-expect-error — on a subscriber
    void new ReportSubscriber().dispatch(new ReportFiledEvent());
    // @ts-expect-error — and on a job
    void new ReportJob().dispatch(new ReportFiledEvent());
}

function optionsShape(): void
{
    type _Options = [
        Expect<Equal<TransactionalOptions<number>["afterCommit"], ((result: number) => void | Promise<void>) | undefined>>,
        Expect<Equal<TransactionalOptions<number>["connection"], string | undefined>>,
    ];

    const optionsTyped: _Options = [true, true];

    void optionsTyped;
}

type Ledger = AggregateRoot<number>;

function contractShape(): void
{
    type _Contract = [
        Expect<Equal<AggregateRepositoryContract<Ledger>, DeclaredContract<Ledger>>>,
        Expect<Equal<Parameters<AggregateRepositoryContract<Ledger>["find"]>[0], number>>,
        Expect<Equal<ReturnType<AggregateRepositoryContract<Ledger>["find"]>, Promise<Ledger | null>>>,
    ];

    const contractTyped: _Contract = [true, true, true];

    void contractTyped;
}

describe("the application bases' typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect([typeof protectedOutside, typeof optionsShape, typeof contractShape, typeof ReportService]).toEqual(["function", "function", "function", "function"]);
    });
});
