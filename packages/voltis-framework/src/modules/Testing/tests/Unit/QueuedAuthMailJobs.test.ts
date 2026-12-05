import { describe, expect, test } from "bun:test";

import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { SendAuthMailJob } from "@voltis/modules/Auth/FrameworkJobs/SendAuthMailJob";
import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";
import { QueuedAuthMailJobs } from "@voltis/modules/Testing/Internal/Auth/QueuedAuthMailJobs";

/**
 * The shapes the auth live cases compare the queue's tables with. A key
 * that named another job, or a shape that held a field the real row
 * lacks, would fail every case that reads a queued auth email for a
 * reason of its own; a shape that left a field out would let a payload
 * carrying something more, a token say, through unseen.
 */

describe("QueuedAuthMailJobs", () =>
{
    test("the key is the one the framework's job that sends auth mail is registered under: the framework's prefix, then the job's own name", () =>
    {
        expect(QueuedAuthMailJobs.SEND_AUTH_MAIL_JOB_KEY).toBe(`${FrameworkJobRegistry.KEY_PREFIX}${SendAuthMailJob.displayName}`);
    });

    test("jobOf() names the job, and a payload of which email and the user's id, with nothing else", () =>
    {
        expect(QueuedAuthMailJobs.jobOf(AuthMailKind.PasswordReset, 7)).toEqual({
            job: "voltis#SendAuthMailJob",
            payload: { kind: "password-reset", userId: 7 },
        });
    });

    test("waitingRowOf() is a framework job on the default queue, run once with one attempt, carrying the payload given", () =>
    {
        const payload = { kind: AuthMailKind.EmailChangeNotice, userId: 7, previousEmail: "ada@example.test", newEmail: "ada.new@example.test" };

        expect(QueuedAuthMailJobs.waitingRowOf(payload)).toEqual({
            job: "voltis#SendAuthMailJob",
            kind: "framework",
            queue: "default",
            run_once: true,
            max_attempts: 1,
            payload: payload,
        });
    });
});
