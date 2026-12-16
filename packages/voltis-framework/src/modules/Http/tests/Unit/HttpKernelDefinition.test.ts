import { describe, expect, test } from "bun:test";
import type { Application } from "#voltis/modules/System/Application";
import type { Context } from "#voltis/modules/Http/Context";
import { HttpExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";
import type { ExceptionHandlerMapping } from "#voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { HttpKernelDefinition } from "#voltis/modules/Http/HttpKernelDefinition";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { InputTransform } from "#voltis/modules/Http/Inputs/Transforms/InputTransform";
import type { InputTransformReference } from "#voltis/modules/Http/Inputs/Transforms/InputTransform";
import { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
import type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
import type { MiddlewareReference } from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";

/**
 * Minimal Application stub that records every fluent registration call. We do
 * not need a full Application — the contract `HttpKernelDefinition.register()`
 * exercises is exactly the four fluent methods this stub captures.
 */
class ApplicationCallRecorder
{
    public middlewareCalls: readonly MiddlewareReference[][] = [];
    public afterMiddlewareCalls: readonly MiddlewareReference[][] = [];
    public exceptionHandlerCalls: readonly ExceptionHandlerMapping[][] = [];
    public inputTransformCalls: readonly InputTransformReference[][] = [];

    public middleware(...references: MiddlewareReference[]): this
    {
        this.middlewareCalls = [...this.middlewareCalls, references];
        return this;
    }

    public afterMiddleware(...references: MiddlewareReference[]): this
    {
        this.afterMiddlewareCalls = [...this.afterMiddlewareCalls, references];
        return this;
    }

    public exceptionHandlers(...mappings: ExceptionHandlerMapping[]): this
    {
        this.exceptionHandlerCalls = [...this.exceptionHandlerCalls, mappings];
        return this;
    }

    public inputTransforms(...references: InputTransformReference[]): this
    {
        this.inputTransformCalls = [...this.inputTransformCalls, references];
        return this;
    }

    public asApplication(): Application
    {
        return this as unknown as Application;
    }
}

class FirstStubMiddleware extends Middleware
{
    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

class SecondStubMiddleware extends Middleware
{
    public async handle(_context: Context, next: MiddlewareNext): Promise<HttpResponse>
    {
        return next();
    }
}

class StubExceptionHandler extends HttpExceptionHandler
{
    public override report(): ExceptionReport
    {
        return ExceptionReport.suppress();
    }
}

class FirstStubInputTransform implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return input;
    }
}

class SecondStubInputTransform implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return input;
    }
}

class EmptyHttpKernel extends HttpKernelDefinition
{
    // Inherits all default empty arrays — used to verify register() is a
    // complete no-op when nothing is declared.
}

class FullyPopulatedHttpKernel extends HttpKernelDefinition
{
    protected override readonly globalBeforeMiddleware: readonly MiddlewareReference[] = [
        FirstStubMiddleware,
        SecondStubMiddleware,
    ];

    protected override readonly globalAfterMiddleware: readonly MiddlewareReference[] = [
        SecondStubMiddleware,
    ];

    protected override readonly exceptionHandlers: readonly ExceptionHandlerMapping[] = [
        {
            exceptions: [HttpException],
            handler: StubExceptionHandler,
        },
    ];

    protected override readonly inputTransforms: readonly InputTransformReference[] = [
        FirstStubInputTransform,
        SecondStubInputTransform,
    ];
}

class OnlyBeforeMiddlewareHttpKernel extends HttpKernelDefinition
{
    protected override readonly globalBeforeMiddleware: readonly MiddlewareReference[] = [
        FirstStubMiddleware,
    ];

    // The other three arrays remain at their inherited empty defaults — the
    // expectation is that register() leaves the corresponding fluent methods
    // untouched.
}

class OnlyInputTransformsHttpKernel extends HttpKernelDefinition
{
    protected override readonly inputTransforms: readonly InputTransformReference[] = [
        FirstStubInputTransform,
    ];

    // Every other field remains at its inherited empty default — register()
    // must forward only the input transforms and leave the middleware /
    // exception-handler fluent methods entirely untouched.
}

describe("HttpKernelDefinition", () => {
    describe("register() with empty defaults (no fields overridden)", () => {
        test("does not call middleware() when globalBeforeMiddleware is empty", () => {
            const recorder = new ApplicationCallRecorder();
            const kernel = new EmptyHttpKernel();

            kernel.register(recorder.asApplication());

            expect(recorder.middlewareCalls).toHaveLength(0);
        });

        test("does not call afterMiddleware() when globalAfterMiddleware is empty", () => {
            const recorder = new ApplicationCallRecorder();
            const kernel = new EmptyHttpKernel();

            kernel.register(recorder.asApplication());

            expect(recorder.afterMiddlewareCalls).toHaveLength(0);
        });

        test("does not call exceptionHandlers() when exceptionHandlers is empty", () => {
            const recorder = new ApplicationCallRecorder();
            const kernel = new EmptyHttpKernel();

            kernel.register(recorder.asApplication());

            expect(recorder.exceptionHandlerCalls).toHaveLength(0);
        });

        test("does not call inputTransforms() when inputTransforms is left at its empty default", () => {
            // A kernel that declares no `inputTransforms` override inherits the
            // base `[]`. register()'s `length > 0` guard must therefore skip
            // the fluent call entirely — a kernel that declares nothing
            // normalises nothing.
            const recorder = new ApplicationCallRecorder();
            const kernel = new EmptyHttpKernel();

            kernel.register(recorder.asApplication());

            expect(recorder.inputTransformCalls).toHaveLength(0);
        });
    });

    describe("register() with all four fields populated", () => {
        test("calls middleware() exactly once with every declared global before middleware reference", () => {
            const recorder = new ApplicationCallRecorder();
            const kernel = new FullyPopulatedHttpKernel();

            kernel.register(recorder.asApplication());

            expect(recorder.middlewareCalls).toHaveLength(1);
            const firstCall = recorder.middlewareCalls[0];
            expect(firstCall).toBeDefined();
            expect(firstCall).toHaveLength(2);
            expect(firstCall![0]).toBe(FirstStubMiddleware);
            expect(firstCall![1]).toBe(SecondStubMiddleware);
        });

        test("calls afterMiddleware() exactly once with every declared global after middleware reference", () => {
            const recorder = new ApplicationCallRecorder();
            const kernel = new FullyPopulatedHttpKernel();

            kernel.register(recorder.asApplication());

            expect(recorder.afterMiddlewareCalls).toHaveLength(1);
            const firstCall = recorder.afterMiddlewareCalls[0];
            expect(firstCall).toBeDefined();
            expect(firstCall).toHaveLength(1);
            expect(firstCall![0]).toBe(SecondStubMiddleware);
        });

        test("calls exceptionHandlers() exactly once with every declared mapping", () => {
            const recorder = new ApplicationCallRecorder();
            const kernel = new FullyPopulatedHttpKernel();

            kernel.register(recorder.asApplication());

            expect(recorder.exceptionHandlerCalls).toHaveLength(1);
            const firstCall = recorder.exceptionHandlerCalls[0];
            expect(firstCall).toBeDefined();
            expect(firstCall).toHaveLength(1);
            const firstMapping = firstCall![0];
            expect(firstMapping).toBeDefined();
            expect(firstMapping!.handler).toBe(StubExceptionHandler);
        });

        test("calls inputTransforms() exactly once with every declared transform reference, preserving declaration order", () => {
            // Order is load-bearing: input transforms apply in declaration
            // order, so register() must spread the field into a single
            // `inputTransforms(First, Second)` call with the references in the
            // exact sequence the kernel declared them — not reordered, not
            // split across two calls.
            const recorder = new ApplicationCallRecorder();
            const kernel = new FullyPopulatedHttpKernel();

            kernel.register(recorder.asApplication());

            expect(recorder.inputTransformCalls).toHaveLength(1);
            const firstCall = recorder.inputTransformCalls[0];
            expect(firstCall).toBeDefined();
            expect(firstCall).toHaveLength(2);
            expect(firstCall![0]).toBe(FirstStubInputTransform);
            expect(firstCall![1]).toBe(SecondStubInputTransform);
        });
    });

    describe("partial override (only one field populated)", () => {
        test("populated field triggers its fluent call; the others remain untouched", () => {
            const recorder = new ApplicationCallRecorder();
            const kernel = new OnlyBeforeMiddlewareHttpKernel();

            kernel.register(recorder.asApplication());

            expect(recorder.middlewareCalls).toHaveLength(1);
            const firstCall = recorder.middlewareCalls[0];
            expect(firstCall).toBeDefined();
            expect(firstCall).toHaveLength(1);
            expect(firstCall![0]).toBe(FirstStubMiddleware);
            expect(recorder.afterMiddlewareCalls).toHaveLength(0);
            expect(recorder.exceptionHandlerCalls).toHaveLength(0);
            expect(recorder.inputTransformCalls).toHaveLength(0);
        });

        test("a kernel declaring only inputTransforms forwards them and leaves middleware / exception-handler methods untouched", () => {
            // The mirror of the case above: declaring only the newest field
            // must drive only its fluent call. This pins that `inputTransforms`
            // is wired independently of the three older fields — none of the
            // other guards fire, so no middleware or exception-handler call is
            // made.
            const recorder = new ApplicationCallRecorder();
            const kernel = new OnlyInputTransformsHttpKernel();

            kernel.register(recorder.asApplication());

            expect(recorder.inputTransformCalls).toHaveLength(1);
            const firstCall = recorder.inputTransformCalls[0];
            expect(firstCall).toBeDefined();
            expect(firstCall).toHaveLength(1);
            expect(firstCall![0]).toBe(FirstStubInputTransform);
            expect(recorder.middlewareCalls).toHaveLength(0);
            expect(recorder.afterMiddlewareCalls).toHaveLength(0);
            expect(recorder.exceptionHandlerCalls).toHaveLength(0);
        });
    });

    describe("idempotency / safety", () => {
        test("repeated register() calls re-register every populated field each time", () => {
            // The base class does not internally track whether register() has
            // already run — guarding against double-registration is the
            // application's responsibility (it throws if registration happens
            // post-boot). This test locks that contract in: each invocation
            // produces one call per populated field.
            const recorder = new ApplicationCallRecorder();
            const kernel = new FullyPopulatedHttpKernel();

            kernel.register(recorder.asApplication());
            kernel.register(recorder.asApplication());

            expect(recorder.middlewareCalls).toHaveLength(2);
            expect(recorder.afterMiddlewareCalls).toHaveLength(2);
            expect(recorder.exceptionHandlerCalls).toHaveLength(2);
            expect(recorder.inputTransformCalls).toHaveLength(2);
        });
    });
});
