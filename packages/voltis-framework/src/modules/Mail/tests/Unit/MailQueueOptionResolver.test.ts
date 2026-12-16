import { describe, expect, test } from "bun:test";

import { Duration } from "#voltis/modules/DateTime/Duration";
import { Backoff } from "#voltis/modules/Job/Backoff";
import type { MailQueueConfig } from "#voltis/modules/Mail/Config/MailConfig";
import { InvalidMailQueueOptionError } from "#voltis/modules/Mail/Errors/InvalidMailQueueOptionError";
import { MailQueueOptionResolver } from "#voltis/modules/Mail/Internal/MailQueueOptionResolver";
import { MailMessage } from "#voltis/modules/Mail/MailMessage";
import { MailSettings } from "#voltis/modules/Mail/MailSettings";
import type { MailClass } from "#voltis/modules/Mail/Types/MailClass";
import type { ResolvedMailQueueOptions } from "#voltis/modules/Mail/Types/ResolvedMailQueueOptions";
import { QueueValueDomain } from "#voltis/modules/Queue/Internal/QueueValueDomain";

/**
 * How a queued mail's options are settled: the `queue()` call first, then
 * what the mail class declares, then the `queue` block of
 * `config/mail.ts`, and what none of them says left to the queue. The
 * number of attempts also picks the job that carries the mail: with one
 * attempt it is the job that never runs twice, which is what keeps a
 * queued mail from being sent twice by default.
 *
 * A value the queue would refuse is refused here first, naming the mail
 * and not the framework's delivery job, which the application never
 * wrote.
 */

const MAIL_LABEL: string = "The mail 'WelcomeMail'";

const CALL_BACKOFF: Backoff = Backoff.fixed(Duration.ofSeconds(1));
const CLASS_BACKOFF: Backoff = Backoff.fixed(Duration.ofSeconds(2));
const CONFIG_BACKOFF: Backoff = Backoff.fixed(Duration.ofSeconds(3));

const CALL_DELAY: Duration = Duration.ofMinutes(1);
const CLASS_DELAY: Duration = Duration.ofMinutes(2);

/** Settings whose `queue` block is `queueConfig`, or absent when none is given. */
function settingsWith(queueConfig?: MailQueueConfig): MailSettings
{
    return MailSettings.fromConfig({
        default: "log",
        mailers: { log: { driver: "log" } },
        ...(queueConfig === undefined ? {} : { queue: queueConfig }),
    }, null);
}

/** A mail class declaring `statics`, which is all the resolver reads of one. */
function mailClassDeclaring(statics: Record<string, unknown>): MailClass
{
    class DeclaringMail extends MailMessage
    {
        public override subject(): string
        {
            return "A queued mail";
        }
    }

    return Object.assign(DeclaringMail, statics) as unknown as MailClass;
}

function resolve(mailClass: MailClass | null, callOptions: unknown, settings: MailSettings = settingsWith()): ResolvedMailQueueOptions
{
    return MailQueueOptionResolver.resolve(mailClass, callOptions, settings, MAIL_LABEL);
}

/** The refusal resolving gives, failing loud when the options resolve or another error is thrown. */
function refusalOf(mailClass: MailClass | null, callOptions: unknown, settings: MailSettings = settingsWith()): InvalidMailQueueOptionError
{
    try
    {
        resolve(mailClass, callOptions, settings);
    }
    catch (resolveError)
    {
        if (resolveError instanceof InvalidMailQueueOptionError)
        {
            return resolveError;
        }

        throw resolveError;
    }

    throw new Error("The options resolved, and a refusal was expected.");
}

describe("MailQueueOptionResolver — where each option comes from", () =>
{
    test("with nothing said anywhere, the queue is told nothing, and the mail gets the one attempt of the job that runs once", () =>
    {
        expect(resolve(null, undefined)).toEqual({ runsOnce: true, connectionOrigin: null, queueOptions: {} });
        expect(resolve(mailClassDeclaring({}), {})).toEqual({ runsOnce: true, connectionOrigin: null, queueOptions: {} });
    });

    test("the call's own options are each passed on", () =>
    {
        const resolved = resolve(null, { queue: "mail", connection: "database", delay: CALL_DELAY, backoff: CALL_BACKOFF, maxAttempts: 3 });

        expect(resolved).toEqual({
            runsOnce: false,
            connectionOrigin: "call",
            queueOptions: { queue: "mail", connection: "database", delay: CALL_DELAY, backoff: CALL_BACKOFF, maxAttempts: 3 },
        });
    });

    test("what the mail class declares is used when the call says nothing", () =>
    {
        const mailClass = mailClassDeclaring({ queue: "class-queue", connection: "class-connection", delay: CLASS_DELAY, backoff: CLASS_BACKOFF, maxAttempts: 5 });

        expect(resolve(mailClass, undefined)).toEqual({
            runsOnce: false,
            connectionOrigin: "class",
            queueOptions: { queue: "class-queue", connection: "class-connection", delay: CLASS_DELAY, backoff: CLASS_BACKOFF, maxAttempts: 5 },
        });
    });

    test("the queue block of config/mail.ts is used when neither the call nor the class says", () =>
    {
        const settings = settingsWith({ queue: "config-queue", connection: "config-connection", backoff: CONFIG_BACKOFF, maxAttempts: 4 });

        expect(resolve(mailClassDeclaring({}), undefined, settings)).toEqual({
            runsOnce: false,
            connectionOrigin: "config",
            queueOptions: { queue: "config-queue", connection: "config-connection", backoff: CONFIG_BACKOFF, maxAttempts: 4 },
        });
    });

    test("for every option, the call beats the class, and the class beats the config", () =>
    {
        const settings = settingsWith({ queue: "config-queue", connection: "config-connection", backoff: CONFIG_BACKOFF, maxAttempts: 4 });
        const mailClass = mailClassDeclaring({ queue: "class-queue", connection: "class-connection", delay: CLASS_DELAY, backoff: CLASS_BACKOFF, maxAttempts: 5 });
        const callOptions = { queue: "call-queue", connection: "call-connection", delay: CALL_DELAY, backoff: CALL_BACKOFF, maxAttempts: 6 };

        expect(resolve(mailClass, callOptions, settings).queueOptions).toEqual(callOptions);
        expect(resolve(mailClass, undefined, settings).queueOptions).toEqual({
            queue: "class-queue", connection: "class-connection", delay: CLASS_DELAY, backoff: CLASS_BACKOFF, maxAttempts: 5,
        });
    });

    test("the sources are merged option by option: a call that names only the queue leaves the rest to the class and the config", () =>
    {
        const settings = settingsWith({ connection: "config-connection", maxAttempts: 4 });
        const mailClass = mailClassDeclaring({ delay: CLASS_DELAY, maxAttempts: 2 });

        expect(resolve(mailClass, { queue: "call-queue" }, settings).queueOptions).toEqual({
            queue: "call-queue", connection: "config-connection", delay: CLASS_DELAY, maxAttempts: 2,
        });
    });

    test("an option the call passes as undefined counts as left out, so the class's value is used", () =>
    {
        const mailClass = mailClassDeclaring({ queue: "class-queue" });

        expect(resolve(mailClass, { queue: undefined }).queueOptions).toEqual({ queue: "class-queue" });
    });

    test("a delay of zero is a delay the call chose, and beats the class's", () =>
    {
        const zeroDelay = Duration.ofMilliseconds(0);

        expect(resolve(mailClassDeclaring({ delay: CLASS_DELAY }), { delay: zeroDelay }).queueOptions).toEqual({ delay: zeroDelay });
    });
});

describe("MailQueueOptionResolver — the timeout of one attempt", () =>
{
    test("a class's timeout is passed on", () =>
    {
        const timeout = Duration.ofSeconds(20);

        expect(resolve(mailClassDeclaring({ timeout: timeout }), undefined).queueOptions).toEqual({ timeout: timeout });
    });

    test("a class's timeout of null is passed on as null, which means no limit, and is not the same as saying nothing", () =>
    {
        expect(resolve(mailClassDeclaring({ timeout: null }), undefined).queueOptions).toEqual({ timeout: null });
        expect("timeout" in resolve(mailClassDeclaring({}), undefined).queueOptions).toBe(false);
    });

    test("a call cannot pass a timeout: it is refused as not an option of a queued mail, listing the ones there are", () =>
    {
        const refusal = refusalOf(null, { timeout: Duration.ofSeconds(20) });

        expect(refusal.option).toBe("timeout");
        expect(refusal.message).toContain("queue() takes delay, queue, connection, maxAttempts and backoff.");
    });
});

describe("MailQueueOptionResolver — one attempt picks the job that runs once", () =>
{
    test("one attempt asked for by the call runs once, over a class and a config that ask for more", () =>
    {
        const resolved = resolve(mailClassDeclaring({ maxAttempts: 3 }), { maxAttempts: 1 }, settingsWith({ maxAttempts: 4 }));

        expect(resolved.runsOnce).toBe(true);
        expect("maxAttempts" in resolved.queueOptions).toBe(false);
    });

    test("one attempt declared by the class runs once, over a config that asks for more", () =>
    {
        const resolved = resolve(mailClassDeclaring({ maxAttempts: 1 }), undefined, settingsWith({ maxAttempts: 4 }));

        expect(resolved.runsOnce).toBe(true);
        expect("maxAttempts" in resolved.queueOptions).toBe(false);
    });

    test("one attempt in the config runs once, and so does a config that names no number", () =>
    {
        expect(resolve(null, undefined, settingsWith({ maxAttempts: 1 })).runsOnce).toBe(true);
        expect(resolve(null, undefined, settingsWith({})).runsOnce).toBe(true);
    });

    test("two attempts, from any source, are carried by the job that retries, with the number passed on", () =>
    {
        expect(resolve(null, { maxAttempts: 2 })).toEqual({ runsOnce: false, connectionOrigin: null, queueOptions: { maxAttempts: 2 } });
        expect(resolve(mailClassDeclaring({ maxAttempts: 2 }), undefined)).toEqual({ runsOnce: false, connectionOrigin: null, queueOptions: { maxAttempts: 2 } });
        expect(resolve(null, undefined, settingsWith({ maxAttempts: 2 }))).toEqual({ runsOnce: false, connectionOrigin: null, queueOptions: { maxAttempts: 2 } });
    });

    test("a mail that runs once still has its other options passed on", () =>
    {
        const resolved = resolve(null, { maxAttempts: 1, queue: "mail", delay: CALL_DELAY });

        expect(resolved).toEqual({ runsOnce: true, connectionOrigin: null, queueOptions: { queue: "mail", delay: CALL_DELAY } });
    });
});

describe("MailQueueOptionResolver — what the call passes is refused, naming the mail", () =>
{
    test.each([
        ["text", "soon"],
        ["null", null],
        ["an array", [{ delay: CALL_DELAY }]],
        ["a number", 3],
    ])("options that are %s are refused as options", (_label, callOptions) =>
    {
        const refusal = refusalOf(null, callOptions);

        expect(refusal.option).toBe("options");
        expect(refusal.mailName).toBe(MAIL_LABEL);
        expect(refusal.message).toStartWith(`${MAIL_LABEL} cannot be queued: its 'options' option must be an object`);
    });

    test.each([
        ["onLeaseLost"],
        ["runOnce"],
        ["attempts"],
    ])("an option named %s, which a queued mail does not take, is refused by its name", (optionName) =>
    {
        const refusal = refusalOf(null, { [optionName]: 1 });

        expect(refusal.option).toBe(optionName);
        expect(refusal.message).toContain("is not an option of a queued mail.");
    });

    test("an unknown option's name is cut to 64 characters, so a hostile key cannot fill the message", () =>
    {
        const refusal = refusalOf(null, { ["x".repeat(500)]: 1 });

        expect(refusal.option).toBe("x".repeat(64));
    });

    test.each([
        ["queue", QueueValueDomain.INTERNAL_QUEUE_NAME, "the queue the framework keeps for its own jobs"],
        ["queue", "", "must be a non-empty name"],
        ["queue", "two words", "must be a non-empty name"],
        ["queue", null, "must be a non-empty name"],
        ["connection", "", "must be a queue connection's name: text that is not empty."],
        ["connection", "   ", "must be a queue connection's name: text that is not empty."],
        ["connection", 5, "must be a queue connection's name: text that is not empty."],
        ["delay", 5_000, "must be a Duration of a fixed length"],
        ["delay", Duration.ofMonths(1), "must be a Duration of a fixed length"],
        ["delay", Duration.ofSeconds(-1), "and not negative."],
        ["backoff", Duration.ofSeconds(1), "must be a Backoff"],
        ["backoff", {}, "must be a Backoff"],
        ["maxAttempts", 0, "must be a whole number from 1 to"],
        ["maxAttempts", 1.5, "must be a whole number from 1 to"],
        ["maxAttempts", QueueValueDomain.MAXIMUM_ATTEMPTS + 1, "must be a whole number from 1 to"],
        ["maxAttempts", "3", "must be a whole number from 1 to"],
    ])("a %s of %p is refused under its own name, with the queue's rule for it", (optionName, value, requirement) =>
    {
        const refusal = refusalOf(null, { [optionName]: value });

        expect(refusal.option).toBe(optionName);
        expect(refusal.mailName).toBe(MAIL_LABEL);
        expect(refusal.message).toContain(requirement);
        expect(refusal.message).not.toContain("(declared on its class)");
    });

    test("the most attempts the queue counts is taken", () =>
    {
        expect(resolve(null, { maxAttempts: QueueValueDomain.MAXIMUM_ATTEMPTS }).queueOptions).toEqual({ maxAttempts: QueueValueDomain.MAXIMUM_ATTEMPTS });
    });
});

describe("MailQueueOptionResolver — what the mail class declares is refused, saying it is the class's", () =>
{
    test.each([
        ["queue", QueueValueDomain.INTERNAL_QUEUE_NAME],
        ["connection", ""],
        ["delay", 5_000],
        ["backoff", Duration.ofSeconds(1)],
        ["maxAttempts", 0],
        ["timeout", Duration.ofMilliseconds(0)],
        ["timeout", 30_000],
        ["timeout", Duration.ofMonths(1)],
    ])("a class's %s of %p is refused under its own name", (optionName, value) =>
    {
        const refusal = refusalOf(mailClassDeclaring({ [optionName]: value }), undefined);

        expect(refusal.option).toBe(optionName);
        expect(refusal.mailName).toBe(MAIL_LABEL);
        expect(refusal.message).toContain(`its '${optionName}' option (declared on its class) must be`);
    });

    test("a class's wrong value is refused even when the call's own value would be used in its place", () =>
    {
        const refusal = refusalOf(mailClassDeclaring({ maxAttempts: 0 }), { maxAttempts: 3 });

        expect(refusal.option).toBe("maxAttempts");
        expect(refusal.message).toContain("(declared on its class)");
    });

    test("the call is judged before the class, so its wrong value is the one named when both are wrong", () =>
    {
        const refusal = refusalOf(mailClassDeclaring({ maxAttempts: 0 }), { queue: "" });

        expect(refusal.option).toBe("queue");
        expect(refusal.message).not.toContain("(declared on its class)");
    });

    test("an inline mail, which has no class, is judged by its call and the config alone", () =>
    {
        expect(resolve(null, { maxAttempts: 2 }, settingsWith({ queue: "config-queue" })).queueOptions).toEqual({
            queue: "config-queue", maxAttempts: 2,
        });
    });
});
