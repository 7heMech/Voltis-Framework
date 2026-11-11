import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import packageDefinition from "../../../../../../../package.json" with { type: "json" };
import { CommandContext } from "@voltis/modules/Console/CommandContext";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import { RequestIdProcessor } from "@voltis/modules/Logging/Processors/RequestIdProcessor";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { StatementAnnotator } from "@voltis/modules/Database/Query/Execution/StatementAnnotator";
import { flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { getGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { Context } from "@voltis/modules/Http/Context";
import type { JobContext } from "@voltis/modules/Job/JobContext";
import type { RequestScopeFrame } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";

/**
 * The sqlcommenter comment every statement carries to the driver, so
 * a line in `pg_stat_activity` or the server log names the app, the
 * build, the route, command or job, and the request behind it.
 *
 * Three rules do the safety work and are what these cases pin. The
 * encoding turns `/` into its escape, so no value can close the
 * comment early and turn the rest of a statement into SQL. A
 * statement that ALREADY carries a comment is never touched, because
 * a trailing line comment would swallow the annotation and a
 * statement someone else annotated must not be annotated twice. And a
 * value is never truncated to fit — a cut correlation id looks valid
 * and is not — so an over-long one is dropped whole, named in a debug
 * line that carries the attribute and never the value.
 *
 * Values are names and ids. A parameter value must never reach one,
 * which matters twice over: the annotation rides the statement, so an
 * error's `sql` field carries it too.
 */

const STATEMENT: CompiledStatement = { text: "select \"id\" from \"users\" where \"email\" = $1", parameters: ["ada@example.com"] };

function enabledAnnotator(applicationName: string = "shop"): StatementAnnotator
{
    return new StatementAnnotator({ enabled: true, applicationName });
}

/** The comment's contents, without its delimiters — what the cases assert against. */
function annotationOf(text: string): string
{
    const opened = text.indexOf("/*");

    expect(opened).toBeGreaterThan(-1);

    return text.slice(opened + 2, text.lastIndexOf("*/"));
}

function annotate(annotator: StatementAnnotator = enabledAnnotator()): string
{
    return annotationOf(annotator.annotate(STATEMENT).text);
}

function httpContextWithRoute(routeName: string | null): Context
{
    const context = testContext(new Request("http://localhost/users/1"));

    context.request.setMatchedRoute(HttpMethod.GET, "/users/:id", {}, routeName);

    return context;
}

function inFrame<ReturnType>(channel: RequestScopeChannel, channelContext: object, work: () => ReturnType): ReturnType
{
    return RequestScope.run(
        { requestScopedInstanceStore: new RequestScopedInstanceStore(), channel, channelContext, parentFrame: null },
        work
    );
}

/**
 * The console channel context as the annotator reads it: the frame
 * types its context as a plain object and the annotator narrows by
 * the CHANNEL string, reading one property — so a whole console
 * runtime (input, io, signal traps) is not what this file is about.
 */
function consoleContext(commandName: string): object
{
    return { commandName } as unknown as CommandContext;
}

/**
 * The job channel context as the annotator reads it, as the console one
 * above is: one property, the job's name, which the job kernel takes from
 * the class key on the job's row, before the class is loaded.
 */
function jobContext(jobName: string): object
{
    return { jobName } as unknown as JobContext;
}

/** A frame opened as part of the request `parentFrame` belongs to, as an in-process command's is. */
function frameIn(parentFrame: RequestScopeFrame | null, channel: RequestScopeChannel, channelContext: object): RequestScopeFrame
{
    return { requestScopedInstanceStore: new RequestScopedInstanceStore(), channel, channelContext, parentFrame };
}

let capturedLogs: CapturingTransport;
let restoreLogger: () => void = (): void => undefined;

beforeEach(() => {
    const installed = installCapturingLogger();

    capturedLogs = installed.transport;
    restoreLogger = installed.restore;
    // The annotator reads the ambient request id through the logger,
    // so the processor that carries one has to be wired for these
    // cases exactly as an application's boot wires it.
    getGlobalLogger()
        .setLevel(LogLevel.DEBUG)
        .setFrameworkLevel(LogLevel.DEBUG)
        .setRequestIdProcessor(new RequestIdProcessor());
});

afterEach(() => {
    restoreLogger();
});

describe("StatementAnnotator", () => {
    describe("when annotation is off", () => {
        test("the statement travels as the SAME object — its lock and session facts are never re-copied", () => {
            const annotator = StatementAnnotator.disabled();

            expect(annotator.isEnabled).toBe(false);
            expect(annotator.annotate(STATEMENT)).toBe(STATEMENT);
        });

        test("raw text is handed back unchanged", () => {
            expect(StatementAnnotator.disabled().annotateRawText("select 1")).toBe("select 1");
        });
    });

    describe("the attributes a frameless statement carries", () => {
        test("the app and the framework, sorted lexicographically, each value quoted", () => {
            expect(annotate()).toBe(`application='shop',framework='voltis%3A${packageDefinition.version}'`);
        });

        test("the framework attribute names the build that issued the statement, in name:version form", () => {
            expect(StatementAnnotator.FRAMEWORK_ATTRIBUTE).toBe(`voltis:${packageDefinition.version}`);
        });

        test("an empty application name is omitted rather than written as an empty attribute", () => {
            expect(annotate(enabledAnnotator(""))).toBe(`framework='voltis%3A${packageDefinition.version}'`);
        });

        test("the comment is affixed AFTER the statement, and the statement itself is untouched", () => {
            const annotated = enabledAnnotator().annotate(STATEMENT);

            expect(annotated.text.startsWith(STATEMENT.text)).toBe(true);
            expect(annotated.parameters).toBe(STATEMENT.parameters);
        });

        test("the rest of the statement rides the copy — a truncation to text and parameters would drop the driver's own facts", () => {
            const annotated = enabledAnnotator().annotate({
                text: "select 1",
                parameters: [],
                dirtiesSessionState: true,
            });

            expect(annotated.dirtiesSessionState).toBe(true);
        });

        test("annotateRawText appends the same comment to text nobody compiled", () => {
            expect(enabledAnnotator().annotateRawText("select 1"))
                .toBe(`select 1 /*application='shop',framework='voltis%3A${packageDefinition.version}'*/`);
        });
    });

    describe("what an active frame adds", () => {
        test("an HTTP frame names the matched ROUTE", () => {
            const annotation = inFrame(RequestScopeChannel.HTTP, httpContextWithRoute("users.show"), () => annotate());

            expect(annotation).toContain("route='users.show'");
        });

        test("an HTTP frame whose route has no name adds nothing — an unnamed route names nothing", () => {
            const annotation = inFrame(RequestScopeChannel.HTTP, httpContextWithRoute(null), () => annotate());

            expect(annotation).not.toContain("route=");
        });

        test("a console frame names the COMMAND, with the colon encoded", () => {
            const annotation = inFrame(RequestScopeChannel.CONSOLE, consoleContext("db:probe"), () => annotate());

            expect(annotation).toContain("command='db%3Aprobe'");
        });

        test("a job's frame names the JOB", () => {
            const annotation = inFrame(RequestScopeChannel.JOB, jobContext("SyncCalendarJob"), () => annotate());

            expect(annotation).toContain("job='SyncCalendarJob'");
            expect(annotation).not.toContain("command=");
        });

        test("a job's statement carries the job and the attempt's request id beside the app and the framework, sorted lexicographically", () => {
            // The job kernel runs each attempt under its job id as the
            // request id, so a statement traces to the job and its run.
            const annotation = inFrame(
                RequestScopeChannel.JOB,
                jobContext("SyncCalendarJob"),
                () => log().runWithRequestId("0193f1c2", () => annotate())
            );

            expect(annotation).toBe(
                `application='shop',framework='voltis%3A${packageDefinition.version}',job='SyncCalendarJob',request_id='0193f1c2'`
            );
        });

        test("the frame the statement runs in names its origin, never the request it belongs to: a command a job calls in-process names the command", () => {
            const attemptFrame = frameIn(null, RequestScopeChannel.JOB, jobContext("SyncCalendarJob"));
            const commandFrame = frameIn(attemptFrame, RequestScopeChannel.CONSOLE, consoleContext("calendar:sync"));

            const annotation = RequestScope.run(attemptFrame, () => RequestScope.run(commandFrame, () => annotate()));

            expect(annotation).toContain("command='calendar%3Async'");
            expect(annotation).not.toContain("job=");
        });

        test("a job's frame opened as part of an HTTP request names the job, not the request's route", () => {
            const requestFrame = frameIn(null, RequestScopeChannel.HTTP, httpContextWithRoute("users.show"));
            const attemptFrame = frameIn(requestFrame, RequestScopeChannel.JOB, jobContext("SyncCalendarJob"));

            const annotation = RequestScope.run(requestFrame, () => RequestScope.run(attemptFrame, () => annotate()));

            expect(annotation).toContain("job='SyncCalendarJob'");
            expect(annotation).not.toContain("route=");
        });

        test.each([
            ["a test frame", RequestScopeChannel.TEST],
            ["an out-of-band frame", RequestScopeChannel.OUT_OF_BAND],
        ])("%s names no origin — neither channel has a route, a command or a job to name", (_label, channel) => {
            const annotation = inFrame(channel, {}, () => annotate());

            expect(annotation).toBe(`application='shop',framework='voltis%3A${packageDefinition.version}'`);
        });

        test("the ambient request id rides as request_id", () => {
            const annotation = log().runWithRequestId("2f1c9d", () => annotate());

            expect(annotation).toContain("request_id='2f1c9d'");
        });

        test("all four attributes appear together, sorted lexicographically", () => {
            const annotation = inFrame(
                RequestScopeChannel.HTTP,
                httpContextWithRoute("users.show"),
                () => log().runWithRequestId("2f1c9d", () => annotate())
            );

            expect(annotation).toBe(
                `application='shop',framework='voltis%3A${packageDefinition.version}',request_id='2f1c9d',route='users.show'`
            );
        });
    });

    describe("a value can never break out of the comment it rides in", () => {
        test("a route name carrying a comment terminator and a quote is encoded — the statement keeps exactly ONE comment", () => {
            const hostileRouteName = "users.show'*/; drop table users; --";
            const annotated = inFrame(
                RequestScopeChannel.HTTP,
                httpContextWithRoute(hostileRouteName),
                () => enabledAnnotator().annotate(STATEMENT).text
            );

            expect(annotated.split("*/")).toHaveLength(2);
            expect(annotated).not.toContain("drop table users;");
            expect(annotated).toContain("%2F");
            expect(annotated).toContain("\\'");
        });

        test("a job's name, read off its row's class key, carrying a comment terminator and a quote is encoded — the statement keeps exactly ONE comment", () => {
            // The kernel names the attempt's frame from the key a row
            // stores before it loads the class, so the name is data from
            // outside the process.
            const hostileJobName = "SyncCalendarJob'*/; drop table jobs; --";
            const annotated = inFrame(
                RequestScopeChannel.JOB,
                jobContext(hostileJobName),
                () => enabledAnnotator().annotate(STATEMENT).text
            );

            expect(annotated.split("*/")).toHaveLength(2);
            expect(annotated).not.toContain("drop table jobs;");
            expect(annotated).toContain("%2F");
            expect(annotated).toContain("\\'");
        });

        test("a lone surrogate is made well-formed rather than throwing — the encoder would otherwise stop the statement running", () => {
            const annotation = log().runWithRequestId("id-\uD800-tail", () => annotate());

            expect(annotation).toContain("request_id='id-%EF%BF%BD-tail'");
        });
    });

    describe("an over-long value is dropped whole, never truncated", () => {
        test("the attribute is omitted, the others stay, and a debug line names it without its value", async () => {
            const overlongRequestId = "x".repeat(StatementAnnotator.MAX_SERIALISED_VALUE_LENGTH + 1);
            const annotation = log().runWithRequestId(overlongRequestId, () => annotate());

            await flushTestLogger();

            expect(annotation).not.toContain("request_id");
            expect(annotation).toBe(`application='shop',framework='voltis%3A${packageDefinition.version}'`);

            const [dropLine] = capturedLogs.records().filter(
                (record) => record.message.includes("Statement annotation dropped the 'request_id' attribute")
            );

            expect(dropLine.context).toEqual({ attribute: "request_id" });
            expect(dropLine.message).not.toContain(overlongRequestId);
        });

        test("an over-long job name is dropped whole, its request id still rides, and the debug line names the job attribute without its value", async () => {
            const overlongJobName = "J".repeat(StatementAnnotator.MAX_SERIALISED_VALUE_LENGTH + 1);
            const annotation = inFrame(
                RequestScopeChannel.JOB,
                jobContext(overlongJobName),
                () => log().runWithRequestId("0193f1c2", () => annotate())
            );

            await flushTestLogger();

            expect(annotation).toBe(`application='shop',framework='voltis%3A${packageDefinition.version}',request_id='0193f1c2'`);

            const [dropLine] = capturedLogs.records().filter(
                (record) => record.message.includes("Statement annotation dropped the 'job' attribute")
            );

            expect(dropLine.context).toEqual({ attribute: "job" });
            expect(dropLine.message).not.toContain(overlongJobName);
        });

        test("a value exactly at the cap still rides — the bound is on the SERIALISED form", async () => {
            const atTheCap = "x".repeat(StatementAnnotator.MAX_SERIALISED_VALUE_LENGTH);

            expect(log().runWithRequestId(atTheCap, () => annotate())).toContain(`request_id='${atTheCap}'`);
        });
    });

    describe("a statement that already carries a comment is never rewritten", () => {
        test.each([
            ["a line comment", "select 1 -- already explained"],
            ["a block comment", "/*app='other'*/ select 1"],
            ["a line comment inside a string literal", "select 'a -- b' as probe"],
        ])("%s is returned as the same object", (_label, text) => {
            const statement: CompiledStatement = { text, parameters: [] };

            expect(enabledAnnotator().annotate(statement)).toBe(statement);
        });

        test("the same rule holds on the raw path", () => {
            expect(enabledAnnotator().annotateRawText("select 1 -- explained")).toBe("select 1 -- explained");
        });
    });
});
