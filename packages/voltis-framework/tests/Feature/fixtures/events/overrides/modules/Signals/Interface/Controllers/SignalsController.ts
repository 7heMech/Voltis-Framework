// Composed over `minimal-app` as `modules/Signals/Interface/Controllers/SignalsController.ts`.
import { Controller, bindController } from "#voltis/modules/Http/main";
import type { Context, HttpResponse } from "#voltis/modules/Http/main";
import { SignalRaisedEvent } from "../../Application/Events/SignalRaisedEvent";
import { SignalTrail } from "../../Application/Services/SignalTrail";

// Requests that raise the signal their JSON body names, each answering
// with the trail its listeners left.
export class SignalsControllerDefinition extends Controller
{
    public constructor(private readonly trail: SignalTrail)
    {
        super();
    }

    // POST /signals/raise: dispatches it, so the listeners run now.
    public async raise(context: Context): Promise<HttpResponse>
    {
        const submission = await context.request.json<{ readonly name: string }>();

        await this.dispatch(new SignalRaisedEvent(submission.name));

        return context.response.json({ trailId: this.trail.trailId, trail: this.trail.entries() });
    }

    // POST /signals/raise-on-commit: declares it on a commit with nothing
    // to write, reached through the unit of work the boot connected.
    public async raiseOnCommit(context: Context): Promise<HttpResponse>
    {
        const submission = await context.request.json<{ readonly name: string }>();

        await this.commit({ events: [new SignalRaisedEvent(submission.name)] });

        return context.response.json({ trailId: this.trail.trailId, trail: this.trail.entries() });
    }
}

export const SignalsController = bindController(SignalsControllerDefinition);
