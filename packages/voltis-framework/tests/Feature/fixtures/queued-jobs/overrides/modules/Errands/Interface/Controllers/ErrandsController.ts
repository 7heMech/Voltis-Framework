// Composed over `minimal-app` as `modules/Errands/Interface/Controllers/ErrandsController.ts`.
import { Controller, bindController } from "#voltis/modules/Http/main";
import type { Context, HttpResponse } from "#voltis/modules/Http/main";
import { ErrandFiledEvent } from "../../Application/Events/ErrandFiledEvent";
import { RefuseErrandJob } from "../../Application/Jobs/RefuseErrandJob";
import { RunErrandJob } from "../../Application/Jobs/RunErrandJob";
import { ErrandScope } from "../../Application/Services/ErrandScope";
import { ErrandWitness } from "../../Application/Services/ErrandWitness";
import { ErrandsControllerExceptionHandler } from "./Exceptions/ErrandsControllerExceptionHandler";

// Requests that queue the errand their JSON body names, each answering
// with this request's scope and what the job or listener recorded, read
// after queue() or dispatch() has returned.
export class ErrandsControllerDefinition extends Controller
{
    protected static override exceptionHandler = ErrandsControllerExceptionHandler;

    public constructor(
        private readonly scope: ErrandScope,
        private readonly witness: ErrandWitness
    )
    {
        super();
    }

    // POST /errands/run: queues RunErrandJob through the base's queue().
    public async run(context: Context): Promise<HttpResponse>
    {
        const submission = await context.request.json<{ readonly key: string }>();

        await this.queue(RunErrandJob, { key: submission.key });

        return this.answer(context, submission.key);
    }

    // POST /errands/refuse: queues RefuseErrandJob, which fails, so the
    // answer is the exception handler's, never this action's.
    public async refuse(context: Context): Promise<HttpResponse>
    {
        const submission = await context.request.json<{ readonly key: string }>();

        await this.queue(RefuseErrandJob, { key: submission.key });

        return this.answer(context, submission.key);
    }

    // POST /errands/file: dispatches ErrandFiledEvent, which a queued
    // listener hears.
    public async file(context: Context): Promise<HttpResponse>
    {
        const submission = await context.request.json<{ readonly key: string }>();

        await this.dispatch(new ErrandFiledEvent(submission.key));

        return this.answer(context, submission.key);
    }

    // GET /errands/:key: what was recorded for an errand, from any request.
    public async show(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ records: this.witness.recordsFor(context.request.params["key"] ?? "") });
    }

    private answer(context: Context, key: string): HttpResponse
    {
        return context.response.json({ requestScopeId: this.scope.scopeId, records: this.witness.recordsFor(key) });
    }
}

export const ErrandsController = bindController(ErrandsControllerDefinition);
