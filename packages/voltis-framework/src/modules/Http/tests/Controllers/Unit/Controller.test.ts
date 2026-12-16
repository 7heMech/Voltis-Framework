import { describe, expect, test } from "bun:test";
import { Controller } from "#voltis/modules/Http/Controllers/Controller";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { BadRequestException } from "#voltis/modules/Http/Exceptions/BadRequestException";
import { UnauthorisedException } from "#voltis/modules/Http/Exceptions/UnauthorisedException";
import { ForbiddenException } from "#voltis/modules/Http/Exceptions/ForbiddenException";
import { NotFoundException } from "#voltis/modules/Http/Exceptions/NotFoundException";
import { ConflictException } from "#voltis/modules/Http/Exceptions/ConflictException";
import { GoneException } from "#voltis/modules/Http/Exceptions/GoneException";
import { TooManyRequestsException } from "#voltis/modules/Http/Exceptions/TooManyRequestsException";
import { UnsupportedMediaTypeException } from "#voltis/modules/Http/Exceptions/UnsupportedMediaTypeException";
import { ServiceUnavailableException } from "#voltis/modules/Http/Exceptions/ServiceUnavailableException";
import { ValidationException } from "#voltis/modules/Validation/Exceptions/ValidationException";
import { ControllerExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/ControllerExceptionHandler";
import { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";
import type { Context } from "#voltis/modules/Http/Context";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";

// Concrete subclass that exposes protected helper methods under public wrappers
// so tests can invoke them without using `any` casts.
class TestController extends Controller
{
    public callAbort(status: HttpStatus, message?: string): never
    {
        return this.abort(status, message);
    }

    public callNotFound(message?: string): never
    {
        return this.notFound(message);
    }

    public callBadRequest(message?: string): never
    {
        return this.badRequest(message);
    }

    public callUnauthorised(message?: string): never
    {
        return this.unauthorised(message);
    }

    public callForbidden(message?: string): never
    {
        return this.forbidden(message);
    }

    public callConflict(message?: string): never
    {
        return this.conflict(message);
    }

    public callGone(message?: string): never
    {
        return this.gone(message);
    }

    public callUnsupportedMediaType(mediaType?: string, message?: string): never
    {
        return this.unsupportedMediaType(mediaType, message);
    }

    public callTooManyRequests(retryAfter?: number, message?: string): never
    {
        return this.tooManyRequests(retryAfter, message);
    }

    public callServiceUnavailable(retryAfter?: number, message?: string): never
    {
        return this.serviceUnavailable(retryAfter, message);
    }

    public callValidationFailed(errors: Record<string, string[]>, message?: string): never
    {
        return this.validationFailed(errors, message);
    }
}

describe("Controller", () => {
    describe("subclassing", () => {
        test("can be subclassed", () => {
            class ExampleController extends Controller
            {
                public index(): string
                {
                    return "hello";
                }
            }

            const controllerInstance = new ExampleController();

            expect(controllerInstance).toBeInstanceOf(Controller);
            expect(controllerInstance.index()).toBe("hello");
        });

        test("is a constructable class (used as a DI token)", () => {
            class ExampleController extends Controller {}

            expect(typeof ExampleController).toBe("function");
            expect(typeof ExampleController.prototype).toBe("object");
        });
    });

    describe("abort()", () => {
        test("throws an HttpException with the given status code", () => {
            const controller = new TestController();

            expect(() => controller.callAbort(HttpStatus.FORBIDDEN)).toThrow(HttpException);
        });

        test("thrown exception has the correct status code", () => {
            const controller = new TestController();

            let caught: unknown = null;
            try { controller.callAbort(HttpStatus.NOT_FOUND); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(HttpException);
            expect((caught as HttpException).statusCode).toBe(HttpStatus.NOT_FOUND);
        });

        test("thrown exception uses the generic 'http_exception' machine-readable code", () => {
            const controller = new TestController();

            let caught: unknown = null;
            try { controller.callAbort(HttpStatus.FORBIDDEN); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(HttpException);
            expect((caught as HttpException).code).toBe("http_exception");
        });

        test("thrown exception carries the provided message", () => {
            const controller = new TestController();

            let caught: unknown = null;
            try { controller.callAbort(HttpStatus.FORBIDDEN, "Custom forbidden."); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(HttpException);
            expect((caught as HttpException).message).toBe("Custom forbidden.");
        });

        test("thrown exception uses the default HttpException message when none is provided", () => {
            const controller = new TestController();

            let caught: unknown = null;
            try { controller.callAbort(HttpStatus.FORBIDDEN); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(HttpException);
            expect((caught as HttpException).message).toBe("An HTTP error occurred.");
        });
    });

    describe("notFound()", () => {
        test("throws a NotFoundException with the default message", () => {
            const controller = new TestController();

            expect(() => controller.callNotFound()).toThrow(NotFoundException);
        });

        test("thrown NotFoundException has 404 status code", () => {
            const controller = new TestController();

            let caught: unknown = null;
            try { controller.callNotFound(); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(NotFoundException);
            expect((caught as NotFoundException).statusCode).toBe(HttpStatus.NOT_FOUND);
        });

        test("thrown NotFoundException has the provided custom message", () => {
            const controller = new TestController();

            let caught: unknown = null;
            try { controller.callNotFound("Resource not found."); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(NotFoundException);
            expect((caught as NotFoundException).message).toBe("Resource not found.");
        });
    });

    describe("badRequest()", () => {
        test("throws a BadRequestException with 400 status code", () => {
            const controller = new TestController();

            expect(() => controller.callBadRequest()).toThrow(BadRequestException);

            try { controller.callBadRequest(); }
            catch (error)
            {
                expect((error as BadRequestException).statusCode).toBe(HttpStatus.BAD_REQUEST);
            }
        });

        test("thrown BadRequestException carries a custom message", () => {
            const controller = new TestController();

            let caught: unknown = null;
            try { controller.callBadRequest("Invalid input."); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(BadRequestException);
            expect((caught as BadRequestException).message).toBe("Invalid input.");
        });
    });

    describe("unauthorised()", () => {
        test("throws an UnauthorisedException with 401 status code", () => {
            const controller = new TestController();

            expect(() => controller.callUnauthorised()).toThrow(UnauthorisedException);

            try { controller.callUnauthorised(); }
            catch (error)
            {
                expect((error as UnauthorisedException).statusCode).toBe(HttpStatus.UNAUTHORIZED);
            }
        });
    });

    describe("forbidden()", () => {
        test("throws a ForbiddenException with 403 status code", () => {
            const controller = new TestController();

            expect(() => controller.callForbidden()).toThrow(ForbiddenException);

            try { controller.callForbidden(); }
            catch (error)
            {
                expect((error as ForbiddenException).statusCode).toBe(HttpStatus.FORBIDDEN);
            }
        });
    });

    describe("conflict()", () => {
        test("throws a ConflictException with 409 status code", () => {
            const controller = new TestController();

            expect(() => controller.callConflict()).toThrow(ConflictException);

            try { controller.callConflict(); }
            catch (error)
            {
                expect((error as ConflictException).statusCode).toBe(HttpStatus.CONFLICT);
            }
        });
    });

    describe("gone()", () => {
        test("throws a GoneException with 410 status code", () => {
            const controller = new TestController();

            expect(() => controller.callGone()).toThrow(GoneException);

            try { controller.callGone(); }
            catch (error)
            {
                expect((error as GoneException).statusCode).toBe(HttpStatus.GONE);
            }
        });
    });

    describe("unsupportedMediaType()", () => {
        test("throws an UnsupportedMediaTypeException with 415 status code", () => {
            const controller = new TestController();

            expect(() => controller.callUnsupportedMediaType()).toThrow(UnsupportedMediaTypeException);

            try { controller.callUnsupportedMediaType(); }
            catch (error)
            {
                expect((error as UnsupportedMediaTypeException).statusCode).toBe(HttpStatus.UNSUPPORTED_MEDIA_TYPE);
            }
        });

        test("thrown exception carries the offending media type when provided", () => {
            // Captured outside the catch: a helper that stopped throwing
            // would leave `caught` null and fail the instanceof assertion,
            // rather than skipping every expect and passing vacuously.
            const controller = new TestController();

            let caught: unknown = null;
            try { controller.callUnsupportedMediaType("text/csv"); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(UnsupportedMediaTypeException);
            expect((caught as UnsupportedMediaTypeException).mediaType).toBe("text/csv");
        });

        test("mediaType is null when no value is provided", () => {
            const controller = new TestController();

            let caught: unknown = null;
            try { controller.callUnsupportedMediaType(); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(UnsupportedMediaTypeException);
            expect((caught as UnsupportedMediaTypeException).mediaType).toBeNull();
        });
    });

    describe("tooManyRequests()", () => {
        test("throws a TooManyRequestsException with 429 status code", () => {
            const controller = new TestController();

            expect(() => controller.callTooManyRequests()).toThrow(TooManyRequestsException);

            try { controller.callTooManyRequests(); }
            catch (error)
            {
                expect((error as TooManyRequestsException).statusCode).toBe(HttpStatus.TOO_MANY_REQUESTS);
            }
        });

        test("thrown exception carries the retryAfter value when provided", () => {
            const controller = new TestController();

            let caught: unknown = null;
            try { controller.callTooManyRequests(60); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(TooManyRequestsException);
            expect((caught as TooManyRequestsException).retryAfter).toBe(60);
        });

        test("retryAfter is null when no value is provided", () => {
            const controller = new TestController();

            let caught: unknown = null;
            try { controller.callTooManyRequests(); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(TooManyRequestsException);
            expect((caught as TooManyRequestsException).retryAfter).toBeNull();
        });
    });

    describe("serviceUnavailable()", () => {
        test("throws a ServiceUnavailableException with 503 status code", () => {
            const controller = new TestController();

            expect(() => controller.callServiceUnavailable()).toThrow(ServiceUnavailableException);

            try { controller.callServiceUnavailable(); }
            catch (error)
            {
                expect((error as ServiceUnavailableException).statusCode).toBe(HttpStatus.SERVICE_UNAVAILABLE);
            }
        });

        test("thrown exception carries the retryAfter value when provided", () => {
            const controller = new TestController();

            let caught: unknown = null;
            try { controller.callServiceUnavailable(120); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(ServiceUnavailableException);
            expect((caught as ServiceUnavailableException).retryAfter).toBe(120);
        });

        test("retryAfter is null when no value is provided", () => {
            const controller = new TestController();

            let caught: unknown = null;
            try { controller.callServiceUnavailable(); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(ServiceUnavailableException);
            expect((caught as ServiceUnavailableException).retryAfter).toBeNull();
        });
    });

    describe("validationFailed()", () => {
        test("throws a channel-agnostic ValidationException (no statusCode on the exception itself)", () => {
            // The 422 mapping lives at the HTTP boundary in
            // `DefaultExceptionHandler.render` — see the integration
            // tests for the end-to-end response shape. The exception
            // class itself stays channel-agnostic so non-HTTP
            // callers (CLI commands, jobs) can use the same
            // controller helper indirectly without dragging in HTTP
            // status codes.
            const controller = new TestController();

            expect(() => controller.callValidationFailed({ email: ["required"] })).toThrow(ValidationException);

            try { controller.callValidationFailed({ email: ["required"] }); }
            catch (error)
            {
                expect((error as ValidationException).code).toBe("validation_failed");
                expect((error as unknown as { statusCode?: unknown }).statusCode).toBeUndefined();
            }
        });

        test("thrown ValidationException carries the errors payload", () => {
            const controller = new TestController();
            const errors = { email: ["required", "invalid format"], name: ["too short"] };

            let caught: unknown = null;
            try { controller.callValidationFailed(errors); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(ValidationException);
            expect((caught as ValidationException).errors).toEqual(errors);
        });

        test("thrown ValidationException carries a custom message", () => {
            const controller = new TestController();

            let caught: unknown = null;
            try { controller.callValidationFailed({ email: ["required"] }, "Custom validation message."); }
            catch (error)
            {
                caught = error;
            }

            expect(caught).toBeInstanceOf(ValidationException);
            expect((caught as ValidationException).message).toBe("Custom validation message.");
        });
    });

    describe("static exceptionHandler property", () => {
        test("is undefined by default on a plain subclass", () => {
            class PlainController extends Controller {}

            expect((PlainController as unknown as { exceptionHandler: unknown }).exceptionHandler).toBeUndefined();
        });

        test("can be declared as a static override on a concrete controller", () => {
            class MyExceptionHandler extends ControllerExceptionHandler
            {
                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    return ExceptionReport.error("test_error");
                }

                public override async render(_error: unknown, _context: Context): Promise<HttpResponse | null>
                {
                    return null;
                }
            }

            class MyController extends Controller
            {
                protected static override exceptionHandler = MyExceptionHandler;
            }

            expect((MyController as unknown as { exceptionHandler: unknown }).exceptionHandler).toBe(MyExceptionHandler);
        });

        test("is inherited by subclasses that do not redeclare it", () => {
            class SharedExceptionHandler extends ControllerExceptionHandler
            {
                public override report(_error: unknown, _context: Context): ExceptionReport
                {
                    return ExceptionReport.error("test_error");
                }

                public override async render(_error: unknown, _context: Context): Promise<HttpResponse | null>
                {
                    return null;
                }
            }

            class BaseController extends Controller
            {
                protected static override exceptionHandler = SharedExceptionHandler;
            }

            class ConcreteController extends BaseController {}

            // ConcreteController does not redeclare exceptionHandler, but inherits it via
            // the prototype chain — exactly the same mechanism the invoker relies on.
            expect(
                (ConcreteController as unknown as { exceptionHandler: unknown }).exceptionHandler
            ).toBe(SharedExceptionHandler);
        });
    });

    describe("an action cannot take the name of one of the base's methods", () =>
    {
        test("an action named queue does not compile, since the base's queue() queues a job", () =>
        {
            class InvoiceController extends Controller
            {
                // @ts-expect-error — the base's queue() takes a job class and returns no response, so the action does not match it (TS2416), and it is not declared override (TS4114)
                public async queue(context: Context): Promise<HttpResponse>
                {
                    return context.response.json({ queued: true });
                }
            }

            // The refusal is the type checker's: at runtime the action would
            // shadow the queue() every controller inherits from the base.
            expect(Object.hasOwn(Controller.prototype, "queue")).toBe(true);
            expect(Object.hasOwn(InvoiceController.prototype, "queue")).toBe(true);
        });
    });
});
