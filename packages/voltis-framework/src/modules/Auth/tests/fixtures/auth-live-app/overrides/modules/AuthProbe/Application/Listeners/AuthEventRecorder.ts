// Composed over `queue-live-app` as `modules/AuthProbe/Application/Listeners/AuthEventRecorder.ts`.
import { appendFileSync } from "node:fs";
import { Subscriber } from "@voltis/modules/Application/Subscriber";
import { UserCreatedEvent } from "@voltis/modules/Auth/Events/UserCreatedEvent";
import { UserDeletedEvent } from "@voltis/modules/Auth/Events/UserDeletedEvent";
import { UserSignedInEvent } from "@voltis/modules/Auth/Events/UserSignedInEvent";
import { UserSignedOutEvent } from "@voltis/modules/Auth/Events/UserSignedOutEvent";
import { SignInFailedEvent } from "@voltis/modules/Auth/Events/SignInFailedEvent";
import { PasswordResetRequestedEvent } from "@voltis/modules/Auth/Events/PasswordResetRequestedEvent";
import { PasswordChangedEvent } from "@voltis/modules/Auth/Events/PasswordChangedEvent";
import { EmailVerifiedEvent } from "@voltis/modules/Auth/Events/EmailVerifiedEvent";
import { EmailChangeRequestedEvent } from "@voltis/modules/Auth/Events/EmailChangeRequestedEvent";
import { EmailChangedEvent } from "@voltis/modules/Auth/Events/EmailChangedEvent";
import { ImpersonationStartedEvent } from "@voltis/modules/Auth/Events/ImpersonationStartedEvent";
import { ImpersonationEndedEvent } from "@voltis/modules/Auth/Events/ImpersonationEndedEvent";
import { config } from "@voltis/modules/Config/Helpers/config";
import type { SubscriptionRegistrar } from "@voltis/modules/Events/SubscriptionRegistrar";

/**
 * The live fixture app's own listener for every auth event. Live cases
 * need to see which events were dispatched, in which order and by which
 * process, including a queue worker's. It writes each event it hears as
 * a line of JSON, with the process id, to the file `config/authprobe.ts`
 * names, which `AuthLiveApp.eventsIn()` reads.
 */
export class AuthEventRecorder extends Subscriber
{
    public static override readonly displayName: string = "AuthEventRecorder";

    public static subscribe(events: SubscriptionRegistrar<AuthEventRecorder>): void
    {
        events.on(UserCreatedEvent, (recorder, event) => recorder.write("UserCreatedEvent", event));
        events.on(UserDeletedEvent, (recorder, event) => recorder.write("UserDeletedEvent", event));
        events.on(UserSignedInEvent, (recorder, event) => recorder.write("UserSignedInEvent", event));
        events.on(UserSignedOutEvent, (recorder, event) => recorder.write("UserSignedOutEvent", event));
        events.on(SignInFailedEvent, (recorder, event) => recorder.write("SignInFailedEvent", event));
        events.on(PasswordResetRequestedEvent, (recorder, event) => recorder.write("PasswordResetRequestedEvent", event));
        events.on(PasswordChangedEvent, (recorder, event) => recorder.write("PasswordChangedEvent", event));
        events.on(EmailVerifiedEvent, (recorder, event) => recorder.write("EmailVerifiedEvent", event));
        events.on(EmailChangeRequestedEvent, (recorder, event) => recorder.write("EmailChangeRequestedEvent", event));
        events.on(EmailChangedEvent, (recorder, event) => recorder.write("EmailChangedEvent", event));
        events.on(ImpersonationStartedEvent, (recorder, event) => recorder.write("ImpersonationStartedEvent", event));
        events.on(ImpersonationEndedEvent, (recorder, event) => recorder.write("ImpersonationEndedEvent", event));
    }

    public write(eventName: string, event: object): void
    {
        const line = JSON.stringify({ name: eventName, pid: process.pid, fields: { ...event } }, AuthEventRecorder.bigintAsText);

        appendFileSync(config.getOrFail<string>("authprobe.eventsFile"), `${line}\n`, "utf-8");
    }

    private static bigintAsText(_key: string, value: unknown): unknown
    {
        return typeof value === "bigint" ? value.toString() : value;
    }
}
