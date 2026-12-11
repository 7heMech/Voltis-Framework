import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";
import { Context } from "#voltis/modules/Http/Context";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { HttpExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";
import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import type { ExceptionHandlerMapping } from "#voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { GlobalExceptionResolver } from "#voltis/modules/Http/ExceptionHandling/GlobalExceptionResolver";
import { DuplicateExceptionMappingError } from "#voltis/modules/ExceptionHandling/DuplicateExceptionMappingError";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { NotFoundException } from "#voltis/modules/Http/Exceptions/NotFoundException";
import { ForbiddenException } from "#voltis/modules/Http/Exceptions/ForbiddenException";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import { BadRequestException } from "#voltis/modules/Http/Exceptions/BadRequestException";
import {
    ensureTestLoggerBootstrapped,
    flushTestLogger,
    installCapturingLogger,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";

ensureTestLoggerBootstrapped();

// ---------------------------------------------------------------------------
// Test handlers
// ---------------------------------------------------------------------------

class ValidationGlobalHandler extends HttpExceptionHandler
{
    public override report(_error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.info("Validation failed.");
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof ValidationException)
        {
            return context.response.json(
                { code: "validation_failed", fields: error.errors },
                HttpStatus.UNPROCESSABLE_ENTITY
            );
        }

        return null;
    }
}

class HttpExceptionGlobalHandler extends HttpExceptionHandler
{
    public override report(_error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.warn("Http exception caught at global layer.");
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof HttpException)
        {
            return context.response.json({ code: "global_http", caught: true }, error.statusCode);
        }

        return null;
    }
}

class NotFoundGlobalHandler extends HttpExceptionHandler
{
    public override report(_error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.info("Not-found caught at global layer.");
    }

    public override async render(error: unknown, context: Context): Promise<HttpResponse | null>
    {
        if (error instanceof NotFoundException)
        {
            return context.response.json({ code: "global_not_found" }, HttpStatus.NOT_FOUND);
        }

        return null;
    }
}

/**
 * Reporting-only — overrides only `report()`. Default `render()` returns null.
 */
class AuditOnlyHandler extends HttpExceptionHandler
{
    public override report(error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.warn(
            "Audit log entry.",
            { error: error instanceof Error ? error.message : String(error) }
        );
    }
}

class SuppressingHandler extends HttpExceptionHandler
{
    public override report(_error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.suppress();
    }
}

/**
 * Reporting-only handler used in the DI test below — proves the container
 * actually instantiated and ran the handler when its message appears in the
 * captured log.
 */
class DiProbeHandler extends HttpExceptionHandler
{
    public override report(_error: unknown, _context: Context): ExceptionReport
    {
        return ExceptionReport.error("DI probe handler ran.");
    }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildContainer(handlerClasses: ServiceConstructor<object>[] = []): ServiceContainer
{
    const container = new ServiceContainer({
        basePath: process.cwd(),
        dependencyMap: new Map(),
        classNameIndex: new Map(),
    });

    for (const handlerClass of handlerClasses)
    {
        container.registerFrameworkSingleton(
            handlerClass,
            new (handlerClass as new () => object)() as object
        );
    }

    return container;
}

function makeContext(path: string = "/test"): Context
{
    return testContext(new Request(`https://voltis.test${path}`));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("GlobalExceptionResolver", () => {
    describe("dispatch by closest registered ancestor", () => {
        test("invokes the matched handler for a single-class mapping", async () => {
            const container = buildContainer([ValidationGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [ValidationException], handler: ValidationGlobalHandler },
            ];

            const resolver = new GlobalExceptionResolver(container, mappings);
            const context = makeContext("/users");
            const error = new ValidationException({ email: ["required"] });

            const result = await resolver.resolveAndRun(
                error,
                context,
                container.createRequestScopedInstanceStore(),
                false
            );

            expect(result.response).not.toBeNull();
            expect(result.response).toBeInstanceOf(HttpResponse);
            expect(result.response?.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
        });

        test("matches any class in a multi-class mapping (multi-exception support)", async () => {
            const container = buildContainer([HttpExceptionGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                {
                    exceptions: [NotFoundException, ForbiddenException],
                    handler: HttpExceptionGlobalHandler,
                },
            ];

            const resolver = new GlobalExceptionResolver(container, mappings);

            for (const error of [new NotFoundException("a"), new ForbiddenException("b")])
            {
                const context = makeContext("/test");
                const result = await resolver.resolveAndRun(
                    error,
                    context,
                    container.createRequestScopedInstanceStore(),
                    false
                );

                expect(result.response).not.toBeNull();
            }
        });

        test("a base-class mapping matches any subclass not otherwise registered", async () => {
            // Mapping declares HttpException; thrown error is NotFoundException
            // (a subclass). The prototype walk climbs from NotFoundException →
            // HttpException → matches.
            const container = buildContainer([HttpExceptionGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [HttpException], handler: HttpExceptionGlobalHandler },
            ];

            const resolver = new GlobalExceptionResolver(container, mappings);
            const result = await resolver.resolveAndRun(
                new NotFoundException("x"),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            expect(result.response).not.toBeNull();
        });

        test("specific class always beats base-class — registration order doesn't matter (specific first)", async () => {
            const container = buildContainer([ValidationGlobalHandler, HttpExceptionGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                // Specific declared first
                { exceptions: [ValidationException], handler: ValidationGlobalHandler },
                { exceptions: [HttpException],       handler: HttpExceptionGlobalHandler },
            ];

            const resolver = new GlobalExceptionResolver(container, mappings);
            const result = await resolver.resolveAndRun(
                new ValidationException({ email: ["required"] }),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            // ValidationGlobalHandler renders 422; HttpExceptionGlobalHandler would render
            // a generic { code: "global_http" } envelope at the original status.
            expect(result.response?.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
        });

        test("specific class always beats base-class — registration order doesn't matter (base first)", async () => {
            // The interesting case: registering the catch-all FIRST. Under the
            // old first-match rules, HttpExceptionGlobalHandler would have won
            // and ValidationGlobalHandler would never run. With prototype-walk
            // dispatch, the closer ancestor wins regardless of order.
            const container = buildContainer([HttpExceptionGlobalHandler, ValidationGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                // Broad catch-all declared FIRST
                { exceptions: [HttpException],       handler: HttpExceptionGlobalHandler },
                { exceptions: [ValidationException], handler: ValidationGlobalHandler },
            ];

            const resolver = new GlobalExceptionResolver(container, mappings);
            const result = await resolver.resolveAndRun(
                new ValidationException({ email: ["required"] }),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            // Specific still wins — the prototype walk hits ValidationException
            // before HttpException, regardless of mapping order.
            expect(result.response?.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
        });

        test("walks deeper chains: throw a sub-subclass when a grandparent is registered", async () => {
            // BadRequestException extends HttpException extends Error.
            // Registering only HttpException must still catch BadRequestException
            // through the prototype chain.
            const container = buildContainer([HttpExceptionGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [HttpException], handler: HttpExceptionGlobalHandler },
            ];

            const resolver = new GlobalExceptionResolver(container, mappings);
            const result = await resolver.resolveAndRun(
                new BadRequestException("bad"),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            expect(result.response).not.toBeNull();
            expect(result.response?.status).toBe(HttpStatus.BAD_REQUEST);
        });

        test("siblings of a registered class do not cross-match", async () => {
            // NotFoundGlobalHandler registered for NotFoundException only.
            // ForbiddenException is a sibling subclass of HttpException, not a
            // descendant of NotFoundException — must NOT match.
            const container = buildContainer([NotFoundGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [NotFoundException], handler: NotFoundGlobalHandler },
            ];

            const resolver = new GlobalExceptionResolver(container, mappings);
            const result = await resolver.resolveAndRun(
                new ForbiddenException("nope"),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            // No mapping matches; resolver bows out cleanly.
            expect(result.response).toBeNull();
            expect(result.reported).toBe(false);
        });

        test("returns { response: null, reported: false } when no mapping matches", async () => {
            const container = buildContainer([ValidationGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [ValidationException], handler: ValidationGlobalHandler },
            ];

            const resolver = new GlobalExceptionResolver(container, mappings);
            const result = await resolver.resolveAndRun(
                new Error("not handled"),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            expect(result.response).toBeNull();
            expect(result.reported).toBe(false);
        });

        test("ignores non-object thrown values (string, number, null, undefined)", async () => {
            const container = buildContainer([HttpExceptionGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [HttpException], handler: HttpExceptionGlobalHandler },
            ];

            const resolver = new GlobalExceptionResolver(container, mappings);

            for (const thrown of ["boom", 42, null, undefined])
            {
                const result = await resolver.resolveAndRun(
                    thrown,
                    makeContext(),
                    container.createRequestScopedInstanceStore(),
                    false
                );

                expect(result.response).toBeNull();
                expect(result.reported).toBe(false);
            }
        });
    });

    describe("duplicate registration detection (boot-time)", () => {
        test("throws DuplicateExceptionMappingError when the same exception is mapped to two different handlers", () => {
            const container = buildContainer([ValidationGlobalHandler, HttpExceptionGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [ValidationException], handler: ValidationGlobalHandler },
                { exceptions: [ValidationException], handler: HttpExceptionGlobalHandler },
            ];

            expect(() => new GlobalExceptionResolver(container, mappings))
                .toThrow(DuplicateExceptionMappingError);
        });

        test("throws DuplicateExceptionMappingError when the same exception appears twice within a single multi-class entry", () => {
            // Belt-and-braces: a duplicate inside one entry is just as wrong
            // as a duplicate across two entries.
            const container = buildContainer([HttpExceptionGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                {
                    exceptions: [NotFoundException, NotFoundException],
                    handler: HttpExceptionGlobalHandler,
                },
            ];

            expect(() => new GlobalExceptionResolver(container, mappings))
                .toThrow(DuplicateExceptionMappingError);
        });

        test("throws even when both entries map to the same handler — every duplicate is rejected", () => {
            // Even a redundant declaration pointing at the same handler is
            // rejected. The framework prefers a noisy boot failure to silently
            // accepting duplicate intent.
            const container = buildContainer([HttpExceptionGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [HttpException], handler: HttpExceptionGlobalHandler },
                { exceptions: [HttpException], handler: HttpExceptionGlobalHandler },
            ];

            expect(() => new GlobalExceptionResolver(container, mappings))
                .toThrow(DuplicateExceptionMappingError);
        });

        test("error names the conflicting exception class, the existing handler, and the conflicting handler", () => {
            const container = buildContainer([ValidationGlobalHandler, HttpExceptionGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [ValidationException], handler: ValidationGlobalHandler },
                { exceptions: [ValidationException], handler: HttpExceptionGlobalHandler },
            ];

            try
            {
                new GlobalExceptionResolver(container, mappings);
                throw new Error("Expected DuplicateExceptionMappingError to be thrown.");
            }
            catch (error)
            {
                expect(error).toBeInstanceOf(DuplicateExceptionMappingError);

                const duplicateError = error as DuplicateExceptionMappingError;
                expect(duplicateError.exceptionName).toBe("ValidationException");
                expect(duplicateError.existingHandlerName).toBe("ValidationGlobalHandler");
                expect(duplicateError.conflictingHandlerName).toBe("HttpExceptionGlobalHandler");
            }
        });

        test("a base class and one of its subclasses can both be registered (this is NOT a duplicate)", () => {
            // HttpException → general handler; NotFoundException → specific handler.
            // Neither is a redeclaration of the other; the dispatch rule (closest
            // ancestor wins) handles both cleanly. Boot must succeed.
            const container = buildContainer([HttpExceptionGlobalHandler, NotFoundGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [HttpException],     handler: HttpExceptionGlobalHandler },
                { exceptions: [NotFoundException], handler: NotFoundGlobalHandler },
            ];

            expect(() => new GlobalExceptionResolver(container, mappings)).not.toThrow();
        });

        test("an empty mappings array is valid", () => {
            const container = buildContainer([]);
            expect(() => new GlobalExceptionResolver(container, [])).not.toThrow();
        });
    });

    describe("render() and report() are independent — both run when handler matches", () => {
        test("when render() returns a response, report() ALSO runs and writes a log entry", async () => {
            // Symmetry rule: render and report are decoupled. Even when a
            // handler successfully renders a response, its report() still
            // fires so the exception leaves a structured trail. Userland
            // can return ExceptionReport.suppress() to opt out explicitly.
            const installed = installCapturingLogger();

            try
            {
                const container = buildContainer([ValidationGlobalHandler]);
                const mappings: ExceptionHandlerMapping[] = [
                    { exceptions: [ValidationException], handler: ValidationGlobalHandler },
                ];

                const resolver = new GlobalExceptionResolver(container, mappings);
                const result = await resolver.resolveAndRun(
                    new ValidationException({ email: ["required"] }),
                    makeContext(),
                    container.createRequestScopedInstanceStore(),
                    false
                );

                // The handler rendered a 422 — and reported.
                expect(result.response).not.toBeNull();
                expect(result.response?.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
                // reported flips to true so downstream layers (framework
                // default) skip their own report() — single-log rule.
                expect(result.reported).toBe(true);

                await flushTestLogger();
                const records = installed.transport.records();
                expect(records).toHaveLength(1);
                expect(records[0]?.level).toBe(LogLevel.INFO);
                expect(records[0]?.message).toBe("Validation failed.");
            }
            finally
            {
                installed.restore();
            }
        });

        test("when render() returns null, report() runs and a log entry is written", async () => {
            const installed = installCapturingLogger();

            try
            {
                const container = buildContainer([AuditOnlyHandler]);
                const mappings: ExceptionHandlerMapping[] = [
                    { exceptions: [Error], handler: AuditOnlyHandler },
                ];

                const resolver = new GlobalExceptionResolver(container, mappings);
                const result = await resolver.resolveAndRun(
                    new Error("boom"),
                    makeContext("/x"),
                    container.createRequestScopedInstanceStore(),
                    false
                );

                expect(result.response).toBeNull();
                expect(result.reported).toBe(true);

                await flushTestLogger();
                const records = installed.transport.records();
                expect(records).toHaveLength(1);
                expect(records[0]?.level).toBe(LogLevel.WARN);
                expect(records[0]?.message).toBe("Audit log entry.");
            }
            finally
            {
                installed.restore();
            }
        });

        test("respects alreadyReported = true — does NOT call report() again", async () => {
            const installed = installCapturingLogger();

            try
            {
                const container = buildContainer([AuditOnlyHandler]);
                const mappings: ExceptionHandlerMapping[] = [
                    { exceptions: [Error], handler: AuditOnlyHandler },
                ];

                const resolver = new GlobalExceptionResolver(container, mappings);
                const result = await resolver.resolveAndRun(
                    new Error("boom"),
                    makeContext(),
                    container.createRequestScopedInstanceStore(),
                    true   // per-controller already reported
                );

                expect(result.response).toBeNull();
                // Reported state is preserved as true (it was already true on the way in).
                expect(result.reported).toBe(true);
                // No additional log entry written — single-log-entry rule honoured.
                expect(installed.transport.records()).toHaveLength(0);
            }
            finally
            {
                installed.restore();
            }
        });

        test("suppress-level report writes no log entry but still marks as reported", async () => {
            const installed = installCapturingLogger();

            try
            {
                const container = buildContainer([SuppressingHandler]);
                const mappings: ExceptionHandlerMapping[] = [
                    { exceptions: [Error], handler: SuppressingHandler },
                ];

                const resolver = new GlobalExceptionResolver(container, mappings);
                const result = await resolver.resolveAndRun(
                    new Error("boom"),
                    makeContext(),
                    container.createRequestScopedInstanceStore(),
                    false
                );

                expect(result.response).toBeNull();
                expect(result.reported).toBe(true);
                // suppress() is the explicit opt-out — nothing logged even though
                // reporting "happened" from the caller's perspective.
                expect(installed.transport.records()).toHaveLength(0);
            }
            finally
            {
                installed.restore();
            }
        });
    });

    describe("default report() — handler with no overrides", () => {
        test("a handler that overrides nothing inherits the channel-agnostic default report() and logs at error level", async () => {
            // The base ExceptionHandler<ContextType> ships with a
            // non-abstract default report() that returns
            // ExceptionReport.error(error.message). This test proves that
            // a handler using the default still produces a log entry —
            // even though the handler did not override report() itself.
            class MinimalHandler extends HttpExceptionHandler {}

            const installed = installCapturingLogger();

            try
            {
                const container = buildContainer([MinimalHandler]);
                const mappings: ExceptionHandlerMapping[] = [
                    { exceptions: [Error], handler: MinimalHandler },
                ];

                const resolver = new GlobalExceptionResolver(container, mappings);
                const result = await resolver.resolveAndRun(
                    new Error("default-report should log this"),
                    makeContext("/x"),
                    container.createRequestScopedInstanceStore(),
                    false
                );

                // No render override either — falls through to framework default.
                expect(result.response).toBeNull();
                expect(result.reported).toBe(true);

                await flushTestLogger();
                const records = installed.transport.records();
                expect(records).toHaveLength(1);
                expect(records[0]?.level).toBe(LogLevel.ERROR);
                expect(records[0]?.message).toBe("default-report should log this");
            }
            finally
            {
                installed.restore();
            }
        });

        test("default report() includes error message and stack in log context", async () => {
            class MinimalHandler extends HttpExceptionHandler {}

            const installed = installCapturingLogger();

            try
            {
                const container = buildContainer([MinimalHandler]);
                const mappings: ExceptionHandlerMapping[] = [
                    { exceptions: [Error], handler: MinimalHandler },
                ];

                const resolver = new GlobalExceptionResolver(container, mappings);
                await resolver.resolveAndRun(
                    new Error("with-stack"),
                    makeContext(),
                    container.createRequestScopedInstanceStore(),
                    false
                );

                await flushTestLogger();
                const record = installed.transport.records()[0];
                expect((record?.context.error as Error | undefined)?.message).toBe("with-stack");
                // Stack is best-effort — present on real Error instances.
                expect(typeof (record?.context.error as Error | undefined)?.stack).toBe("string");
            }
            finally
            {
                installed.restore();
            }
        });
    });

    describe("reporting-only handler pattern", () => {
        test("subclass that overrides only report() falls through to framework default", async () => {
            const installed = installCapturingLogger();

            try
            {
                const container = buildContainer([AuditOnlyHandler]);
                const mappings: ExceptionHandlerMapping[] = [
                    { exceptions: [HttpException], handler: AuditOnlyHandler },
                ];

                const resolver = new GlobalExceptionResolver(container, mappings);
                const result = await resolver.resolveAndRun(
                    new ForbiddenException("nope"),
                    makeContext(),
                    container.createRequestScopedInstanceStore(),
                    false
                );

                // Default render returns null → resolver returns response=null,
                // reported=true. Caller (HttpKernel) will then run the framework
                // default render but skip its report.
                expect(result.response).toBeNull();
                expect(result.reported).toBe(true);
                await flushTestLogger();
                expect(installed.transport.records()).toHaveLength(1);
            }
            finally
            {
                installed.restore();
            }
        });
    });

    describe("DI resolution", () => {
        test("handlers are resolved through the service container", async () => {
            // The resolver only sees the handler through the container — if DI
            // weren't wired up, this would throw on resolve. Reuse the
            // single-handler match test with a fresh container scoped to one
            // handler class.
            const container = buildContainer([DiProbeHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [Error], handler: DiProbeHandler },
            ];

            const resolver = new GlobalExceptionResolver(container, mappings);
            const result = await resolver.resolveAndRun(
                new Error("x"),
                makeContext(),
                container.createRequestScopedInstanceStore(),
                false
            );

            // The handler was resolved (no throw) and ran (default render
            // returned null) so we expect a reported=true outcome.
            expect(result.reported).toBe(true);
        });
    });

    describe("handler return contract (strict context.response)", () => {
        // Regression: a global handler must mutate context.response and
        // return it — never construct a fresh HttpResponse. The kernel
        // reads the resolution's `response` field only as a flag (null vs
        // non-null); the actual response value flows through
        // `context.response`. A fresh response would be silently dropped,
        // leaving the client with the empty `context.response` after the
        // kernel's `.reset()`. Fail loudly so the misbehaving handler is
        // easy to find.

        test("rejects with a clear diagnostic when render() returns a fresh HttpResponse instead of context.response", async () => {
            class FreshResponseGlobalHandler extends HttpExceptionHandler
            {
                public override async render(_error: unknown, _context: Context): Promise<HttpResponse | null>
                {
                    // Construct a fresh HttpResponse — wrong. The handler is
                    // expected to mutate context.response and return it.
                    return new HttpResponse();
                }
            }

            const container = buildContainer([FreshResponseGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [Error], handler: FreshResponseGlobalHandler },
            ];

            const resolver = new GlobalExceptionResolver(container, mappings);

            await expect(
                resolver.resolveAndRun(
                    new Error("triggers the bad handler"),
                    makeContext("/contract/1"),
                    container.createRequestScopedInstanceStore(),
                    false
                )
            ).rejects.toThrow(
                /Global exception handler 'FreshResponseGlobalHandler\.render\(\)' returned a different HttpResponse instance than `context\.response`/
            );
        });

        test("accepts context.response.* return value (the supported contract)", async () => {
            // Sanity: mutating context.response and returning it is the
            // only supported pattern, and must continue to work.
            class ContextResponseGlobalHandler extends HttpExceptionHandler
            {
                public override async render(_error: unknown, context: Context): Promise<HttpResponse | null>
                {
                    return context.response.json({ handled: true }, HttpStatus.OK);
                }
            }

            const container = buildContainer([ContextResponseGlobalHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [Error], handler: ContextResponseGlobalHandler },
            ];

            const resolver = new GlobalExceptionResolver(container, mappings);
            const context = makeContext("/contract/2");

            const result = await resolver.resolveAndRun(
                new Error("handler will catch"),
                context,
                container.createRequestScopedInstanceStore(),
                false
            );

            // Returned response IS context.response (identity check holds).
            expect(result.response).toBe(context.response);
            expect(result.response?.status).toBe(HttpStatus.OK);
        });
    });

    describe("failure modes — report() or render() throwing", () => {
        test("rejects when report() itself throws — the error is not silently swallowed", async () => {
            // If a handler's report() throws, the error should propagate out of
            // resolveAndRun. The caller (HttpKernel's inner safety-net try/catch)
            // is responsible for catching it and falling back to a plain 500.
            class ThrowingReportHandler extends HttpExceptionHandler
            {
                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    throw new Error("report() crashed.");
                }
            }

            const container = buildContainer([ThrowingReportHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [Error], handler: ThrowingReportHandler },
            ];

            const resolver = new GlobalExceptionResolver(container, mappings);

            await expect(
                resolver.resolveAndRun(
                    new Error("original error"),
                    makeContext("/test"),
                    container.createRequestScopedInstanceStore(),
                    false
                )
            ).rejects.toThrow("report() crashed.");
        });

        test("rejects when render() throws via an awaited async rejection", async () => {
            // An awaited promise rejection inside render() is semantically
            // identical to a synchronous throw. Verifies the async path is
            // handled correctly.
            class AsyncThrowingRenderHandler extends HttpExceptionHandler
            {
                public override async render(_error: unknown, _context: Context): Promise<HttpResponse | null>
                {
                    await Promise.reject(new Error("Async operation inside render() failed."));
                    // Unreachable — just satisfies the return type.
                    return null;
                }
            }

            const container = buildContainer([AsyncThrowingRenderHandler]);
            const mappings: ExceptionHandlerMapping[] = [
                { exceptions: [Error], handler: AsyncThrowingRenderHandler },
            ];

            const resolver = new GlobalExceptionResolver(container, mappings);

            await expect(
                resolver.resolveAndRun(
                    new Error("original error"),
                    makeContext("/test"),
                    container.createRequestScopedInstanceStore(),
                    false
                )
            ).rejects.toThrow("Async operation inside render() failed.");
        });
    });
});
