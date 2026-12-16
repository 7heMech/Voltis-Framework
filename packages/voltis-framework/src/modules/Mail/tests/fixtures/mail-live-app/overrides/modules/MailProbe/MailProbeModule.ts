// Composed over `queue-live-app` as `modules/MailProbe/MailProbeModule.ts`.
import type { EventRegistrar } from "#voltis/modules/Events/EventRegistrar";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { RecordMailOutcomes } from "./Application/Listeners/RecordMailOutcomes";

/** The mail live fixture's module: its mail classes resolve from the dependency map, and it hears both mail events. */
export class MailProbeModule extends Module
{
    public register(): void
    {
        // Nothing to bind: every mail class resolves from the dependency map.
    }

    public override events(events: EventRegistrar): void
    {
        events.subscribe(RecordMailOutcomes);
    }
}
