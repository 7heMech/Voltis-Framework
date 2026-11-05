// Composed over `live-app` as `modules/Ledger/Interface/Controllers/LedgerController.ts`.
import { Controller, HttpStatus, bindController } from "@voltis/modules/Http/main";
import type { Context, HttpResponse } from "@voltis/modules/Http/main";

import { AccountBook } from "../../Application/Services/AccountBook";
import { DeliveryLog } from "../../Application/Services/DeliveryLog";

// The ledger over HTTP: one action per shape AccountBook's commits take,
// and the deliveries the module's witness has heard.
export class LedgerControllerDefinition extends Controller
{
    public constructor(
        private readonly book: AccountBook,
        private readonly deliveryLog: DeliveryLog,
    )
    {
        super();
    }

    public async open(context: Context): Promise<HttpResponse>
    {
        const { owner } = await context.request.json<{ readonly owner: string }>();

        return context.response.json({ id: await this.book.open(owner) }, HttpStatus.CREATED);
    }

    public async openPair(context: Context): Promise<HttpResponse>
    {
        const { first, second } = await context.request.json<{ readonly first: string; readonly second: string }>();

        await this.book.openPair(first, second);

        return context.response.json({ opened: [first, second] }, HttpStatus.CREATED);
    }

    public async openWithStatement(context: Context): Promise<HttpResponse>
    {
        const { owner } = await context.request.json<{ readonly owner: string }>();

        return context.response.json({ id: await this.book.openWithStatement(owner) }, HttpStatus.CREATED);
    }

    public async openInTransaction(context: Context): Promise<HttpResponse>
    {
        const { owner } = await context.request.json<{ readonly owner: string }>();

        return context.response.json(await this.book.openInTransaction(owner), HttpStatus.CREATED);
    }

    public async openWithTransactionStatement(context: Context): Promise<HttpResponse>
    {
        const { owner } = await context.request.json<{ readonly owner: string }>();

        return context.response.json({ id: await this.book.openWithTransactionStatement(owner) }, HttpStatus.CREATED);
    }

    public async openAfterRollback(context: Context): Promise<HttpResponse>
    {
        const { owner } = await context.request.json<{ readonly owner: string }>();

        return context.response.json(await this.book.openAfterRollback(owner), HttpStatus.CREATED);
    }

    public async openRetried(context: Context): Promise<HttpResponse>
    {
        const { owner } = await context.request.json<{ readonly owner: string }>();

        return context.response.json(await this.book.openRetried(owner), HttpStatus.CREATED);
    }

    public async openBesideFailedSavepoint(context: Context): Promise<HttpResponse>
    {
        const { kept, lost } = await context.request.json<{ readonly kept: string; readonly lost: string }>();

        await this.book.openBesideFailedSavepoint(kept, lost);

        return context.response.json({ opened: kept }, HttpStatus.CREATED);
    }

    public async openThenLoseConnection(context: Context): Promise<HttpResponse>
    {
        const { owner } = await context.request.json<{ readonly owner: string }>();

        await this.book.openThenLoseConnection(owner);

        return context.response.json({ opened: owner }, HttpStatus.CREATED);
    }

    public async rename(context: Context): Promise<HttpResponse>
    {
        const { owner } = await context.request.json<{ readonly owner: string }>();

        await this.book.rename(Number(context.request.params.id), owner);

        return context.response.json({ renamed: owner });
    }

    public deliveries(context: Context): HttpResponse
    {
        return context.response.json(this.deliveryLog.all());
    }
}

export const LedgerController = bindController(LedgerControllerDefinition);
