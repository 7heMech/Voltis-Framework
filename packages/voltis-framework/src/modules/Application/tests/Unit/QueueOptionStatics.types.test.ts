import { describe, expect, test } from "bun:test";

import { ApplicationEvent } from "#voltis/modules/Application/ApplicationEvent";
import { Job } from "#voltis/modules/Application/Job";
import { Listener } from "#voltis/modules/Application/Listener";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { Backoff } from "#voltis/modules/Job/Backoff";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import { JobExceptionHandler } from "#voltis/modules/Job/ExceptionHandling/JobExceptionHandler";

/**
 * The queue options a job class and a queued listener declare as
 * statics, typed as `config/queue.ts` and a call type them: a time is a
 * `Duration`, never a count of milliseconds; a timeout of `null` means no
 * limit; a backoff is a `Backoff`; and what happens when a lease lapses is
 * a `LeaseLost` value.
 *
 * A job class may declare every option, `runOnce` and its own exception
 * handler among them. A listener declares `queued` and only the options a
 * delivery to it takes, so a static the queue never reads for a listener
 * (`runOnce`, `onLeaseLost`) does not compile there rather than being
 * ignored, and a queued listener has no `failed()` hook to override.
 *
 * A static of the wrong type is reported on its class's line, not on the
 * static's own, so each refusal below is a class of its own.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

class UserRegisteredEvent extends ApplicationEvent {}

class DocumentsJobExceptionHandler extends JobExceptionHandler {}

function jobStatics(): readonly unknown[]
{
    class ProcessDocumentJob extends Job<{ documentId: string }>
    {
        public static override queue = "documents";
        public static override connection = "database";
        public static override maxAttempts = 5;
        public static override timeout = Duration.ofMinutes(10);
        public static override backoff = Backoff.exponential({ from: Duration.ofSeconds(30), upTo: Duration.ofHours(1) });
        public static override delay = Duration.ofMinutes(30);
        public static override onLeaseLost = LeaseLost.Fail;
        public static override exceptionHandler = DocumentsJobExceptionHandler;

        public handle(): void {}
    }

    class UnlimitedJob extends Job
    {
        public static override timeout = null;
        public static override backoff = Backoff.fixed(Duration.ofSeconds(10));
        public static override exceptionHandler = null;

        public handle(): void {}
    }

    class ChargeCardJob extends Job<{ paymentId: string }>
    {
        public static override runOnce = true;

        public handle(): void {}
    }

    // @ts-expect-error — a timeout is a Duration, never a count of milliseconds
    class MillisecondTimeoutJob extends Job
    {
        public static override timeout = 30_000;

        public handle(): void {}
    }

    // @ts-expect-error — a delay is a Duration too
    class MillisecondDelayJob extends Job
    {
        public static override delay = 60_000;

        public handle(): void {}
    }

    // @ts-expect-error — a backoff is a Backoff, never a bare Duration
    class DurationBackoffJob extends Job
    {
        public static override backoff = Duration.ofSeconds(30);

        public handle(): void {}
    }

    // @ts-expect-error — maxAttempts is a number, never text
    class TextAttemptsJob extends Job
    {
        public static override maxAttempts = "5";

        public handle(): void {}
    }

    // @ts-expect-error — onLeaseLost is one of the LeaseLost values, never another word
    class UnknownLeaseLostJob extends Job
    {
        public static override onLeaseLost = "ignore";

        public handle(): void {}
    }

    // @ts-expect-error — runOnce is a flag
    class TextRunOnceJob extends Job
    {
        public static override runOnce = "yes";

        public handle(): void {}
    }

    return [
        ProcessDocumentJob,
        UnlimitedJob,
        ChargeCardJob,
        MillisecondTimeoutJob,
        MillisecondDelayJob,
        DurationBackoffJob,
        TextAttemptsJob,
        UnknownLeaseLostJob,
        TextRunOnceJob,
    ];
}

function listenerStatics(): readonly unknown[]
{
    class SendWelcomeEmail extends Listener
    {
        public static override queued = true;
        public static override queue = "mail";
        public static override connection = "database";
        public static override maxAttempts = 3;
        public static override timeout = null;
        public static override backoff = Backoff.fixed(Duration.ofMinutes(1));
        public static override delay = Duration.ofMinutes(5);

        public async handle(event: UserRegisteredEvent): Promise<void>
        {
            void event;
        }
    }

    // @ts-expect-error — queued is a flag, never text
    class TextQueuedListener extends Listener
    {
        public static override queued = "yes";
    }

    // @ts-expect-error — a delivery's delay is a Duration, never a count of milliseconds
    class MillisecondDelayListener extends Listener
    {
        public static override delay = 300_000;
    }

    // @ts-expect-error — and so is its timeout
    class MillisecondTimeoutListener extends Listener
    {
        public static override timeout = 30_000;
    }

    // @ts-expect-error — maxAttempts is a number, never text
    class TextAttemptsListener extends Listener
    {
        public static override maxAttempts = "3";
    }

    class RunOnceListener extends Listener
    {
        // @ts-expect-error — the queue never reads runOnce for a listener, so the base does not declare it
        public static override runOnce = true;
    }

    class LeaseLostListener extends Listener
    {
        // @ts-expect-error — nor onLeaseLost
        public static override onLeaseLost = LeaseLost.Fail;
    }

    class FailedHookListener extends Listener
    {
        // @ts-expect-error — a queued listener has no failed() hook to override
        public override async failed(): Promise<void> {}
    }

    return [
        SendWelcomeEmail,
        TextQueuedListener,
        MillisecondDelayListener,
        MillisecondTimeoutListener,
        TextAttemptsListener,
        RunOnceListener,
        LeaseLostListener,
        FailedHookListener,
    ];
}

describe("the queue option statics' typing", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded.
        // `bun run typecheck` is what enforces the pins.
        expect([typeof jobStatics, typeof listenerStatics]).toEqual(["function", "function"]);
    });
});
