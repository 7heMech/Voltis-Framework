// Composed over `minimal-app` as `modules/Errands/Application/Listeners/RecordErrandFiled.ts`.
import { Listener } from "../../../../shared/Application/Listeners/Listener";
import type { ErrandFiledEvent } from "../Events/ErrandFiledEvent";
import { ErrandScope } from "../Services/ErrandScope";
import { ErrandWitness } from "../Services/ErrandWitness";

// A queued listener: each event it hears is delivered through the queue,
// which runs it as a job of its own.
export class RecordErrandFiled extends Listener
{
    public static override readonly displayName: string = "RecordErrandFiled";

    public static override readonly queued: boolean = true;

    public constructor(
        private readonly scope: ErrandScope,
        private readonly witness: ErrandWitness
    )
    {
        super();
    }

    public handle(event: ErrandFiledEvent): void
    {
        this.witness.record({ ranAs: "queued-listener", key: event.key, scopeId: this.scope.scopeId, detail: {} });
    }
}
