import { describe, expect, test } from "bun:test";
import { HttpException } from "@voltis/modules/Http/Exceptions/HttpException";
import { BadRequestException } from "@voltis/modules/Http/Exceptions/BadRequestException";
import { UnauthorisedException } from "@voltis/modules/Http/Exceptions/UnauthorisedException";
import { ForbiddenException } from "@voltis/modules/Http/Exceptions/ForbiddenException";
import { NotFoundException } from "@voltis/modules/Http/Exceptions/NotFoundException";
import { ConflictException } from "@voltis/modules/Http/Exceptions/ConflictException";
import { GoneException } from "@voltis/modules/Http/Exceptions/GoneException";
import { PayloadTooLargeException } from "@voltis/modules/Http/Exceptions/PayloadTooLargeException";
import { MalformedRouteParameterException } from "@voltis/modules/Http/Exceptions/MalformedRouteParameterException";
import { UnsafeRouteParameterException } from "@voltis/modules/Http/Exceptions/UnsafeRouteParameterException";
import { NotAcceptableException } from "@voltis/modules/Http/Exceptions/NotAcceptableException";
import { TooManyRequestsException } from "@voltis/modules/Http/Exceptions/TooManyRequestsException";
import { UnsupportedMediaTypeException } from "@voltis/modules/Http/Exceptions/UnsupportedMediaTypeException";
import { InternalServerErrorException } from "@voltis/modules/Http/Exceptions/InternalServerErrorException";
import { ServiceUnavailableException } from "@voltis/modules/Http/Exceptions/ServiceUnavailableException";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

describe("HttpException (base)", () => {
    test("extends the native Error class", () => {
        const exception = new HttpException(HttpStatus.BAD_REQUEST, "bad_request");

        expect(exception).toBeInstanceOf(Error);
        expect(exception).toBeInstanceOf(HttpException);
    });

    test("stores the provided status code", () => {
        const exception = new HttpException(HttpStatus.FORBIDDEN, "forbidden");

        expect(exception.statusCode).toBe(HttpStatus.FORBIDDEN);
    });

    test("stores the required machine-readable code", () => {
        const exception = new HttpException(HttpStatus.NOT_FOUND, "not_found");

        expect(exception.code).toBe("not_found");
    });

    test("uses the default message when none is provided", () => {
        const exception = new HttpException(HttpStatus.BAD_REQUEST, "bad_request");

        expect(exception.message).toBe("An HTTP error occurred.");
    });

    test("uses the provided custom message", () => {
        const exception = new HttpException(HttpStatus.BAD_REQUEST, "bad_request", "Custom message.");

        expect(exception.message).toBe("Custom message.");
    });

    test("tells the client its message when no clientMessage is given", () => {
        const exception = new HttpException(HttpStatus.BAD_REQUEST, "bad_request", "Custom message.");

        expect(exception.clientMessage).toBe("Custom message.");
    });

    test("tells the client its clientMessage when one is given, keeping the message for the server", () => {
        const exception = new HttpException(HttpStatus.BAD_REQUEST, "bad_request", "The edge proxy sent X.", {
            clientMessage: "Bad request.",
        });

        expect(exception.message).toBe("The edge proxy sent X.");
        expect(exception.clientMessage).toBe("Bad request.");
    });

    test("sets name to HttpException", () => {
        const exception = new HttpException(HttpStatus.BAD_REQUEST, "bad_request");

        expect(exception.name).toBe("HttpException");
    });

    test("cause is undefined when not provided", () => {
        const exception = new HttpException(HttpStatus.BAD_REQUEST, "bad_request");

        expect(exception.cause).toBeUndefined();
    });

    test("stores the cause when provided via options", () => {
        const root = new Error("root cause");
        const exception = new HttpException(HttpStatus.BAD_REQUEST, "bad_request", undefined, { cause: root });

        expect(exception.cause).toBe(root);
    });

    test("stack trace is populated", () => {
        const exception = new HttpException(HttpStatus.BAD_REQUEST, "bad_request");

        expect(typeof exception.stack).toBe("string");
        expect(exception.stack!.length).toBeGreaterThan(0);
    });
});

describe("BadRequestException (400)", () => {
    test("has 400 status code", () => {
        expect(new BadRequestException().statusCode).toBe(HttpStatus.BAD_REQUEST);
    });

    test("has machine-readable code 'bad_request'", () => {
        expect(new BadRequestException().code).toBe("bad_request");
    });

    test("uses default message when none provided", () => {
        expect(new BadRequestException().message).toBe("Bad Request");
    });

    test("uses custom message when provided", () => {
        expect(new BadRequestException("Field X is missing.").message).toBe("Field X is missing.");
    });

    test("sets name to BadRequestException", () => {
        expect(new BadRequestException().name).toBe("BadRequestException");
    });

    test("is an instanceof HttpException", () => {
        expect(new BadRequestException()).toBeInstanceOf(HttpException);
    });

    test("stores a cause", () => {
        const root = new Error("db error");
        expect(new BadRequestException(undefined, { cause: root }).cause).toBe(root);
    });
});

describe("UnauthorisedException (401)", () => {
    test("has 401 status code", () => {
        expect(new UnauthorisedException().statusCode).toBe(HttpStatus.UNAUTHORIZED);
    });

    test("has machine-readable code 'unauthorised'", () => {
        expect(new UnauthorisedException().code).toBe("unauthorised");
    });

    test("uses default message 'Unauthorized' (HTTP spec spelling)", () => {
        // The class name is British English but the default message follows the HTTP spec.
        expect(new UnauthorisedException().message).toBe("Unauthorized");
    });

    test("uses custom message when provided", () => {
        expect(new UnauthorisedException("Token expired.").message).toBe("Token expired.");
    });

    test("sets name to UnauthorisedException", () => {
        expect(new UnauthorisedException().name).toBe("UnauthorisedException");
    });

    test("is an instanceof HttpException", () => {
        expect(new UnauthorisedException()).toBeInstanceOf(HttpException);
    });
});

describe("ForbiddenException (403)", () => {
    test("has 403 status code", () => {
        expect(new ForbiddenException().statusCode).toBe(HttpStatus.FORBIDDEN);
    });

    test("has machine-readable code 'forbidden'", () => {
        expect(new ForbiddenException().code).toBe("forbidden");
    });

    test("uses default message 'Forbidden'", () => {
        expect(new ForbiddenException().message).toBe("Forbidden");
    });

    test("sets name to ForbiddenException", () => {
        expect(new ForbiddenException().name).toBe("ForbiddenException");
    });

    test("is an instanceof HttpException", () => {
        expect(new ForbiddenException()).toBeInstanceOf(HttpException);
    });
});

describe("NotFoundException (404)", () => {
    test("has 404 status code", () => {
        expect(new NotFoundException().statusCode).toBe(HttpStatus.NOT_FOUND);
    });

    test("has machine-readable code 'not_found'", () => {
        expect(new NotFoundException().code).toBe("not_found");
    });

    test("uses default message 'Not Found'", () => {
        expect(new NotFoundException().message).toBe("Not Found");
    });

    test("uses custom message when provided", () => {
        expect(new NotFoundException("Event #42 does not exist.").message).toBe("Event #42 does not exist.");
    });

    test("sets name to NotFoundException", () => {
        expect(new NotFoundException().name).toBe("NotFoundException");
    });

    test("is an instanceof HttpException", () => {
        expect(new NotFoundException()).toBeInstanceOf(HttpException);
    });

    test("stores a cause", () => {
        const root = new Error("db miss");
        expect(new NotFoundException(undefined, { cause: root }).cause).toBe(root);
    });
});

describe("ConflictException (409)", () => {
    test("has 409 status code", () => {
        expect(new ConflictException().statusCode).toBe(HttpStatus.CONFLICT);
    });

    test("has machine-readable code 'conflict'", () => {
        expect(new ConflictException().code).toBe("conflict");
    });

    test("uses default message 'Conflict'", () => {
        expect(new ConflictException().message).toBe("Conflict");
    });

    test("sets name to ConflictException", () => {
        expect(new ConflictException().name).toBe("ConflictException");
    });

    test("is an instanceof HttpException", () => {
        expect(new ConflictException()).toBeInstanceOf(HttpException);
    });
});

describe("GoneException (410)", () => {
    test("has 410 status code", () => {
        expect(new GoneException().statusCode).toBe(HttpStatus.GONE);
    });

    test("has machine-readable code 'gone'", () => {
        expect(new GoneException().code).toBe("gone");
    });

    test("uses default message 'Gone'", () => {
        expect(new GoneException().message).toBe("Gone");
    });

    test("sets name to GoneException", () => {
        expect(new GoneException().name).toBe("GoneException");
    });

    test("is an instanceof HttpException", () => {
        expect(new GoneException()).toBeInstanceOf(HttpException);
    });
});

describe("PayloadTooLargeException (413)", () => {
    test("has 413 status code — and HttpStatus.PAYLOAD_TOO_LARGE is the RFC's 413", () => {
        expect(HttpStatus.PAYLOAD_TOO_LARGE).toBe(413);
        expect(new PayloadTooLargeException().statusCode).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
    });

    test("has machine-readable code 'payload_too_large'", () => {
        expect(new PayloadTooLargeException().code).toBe("payload_too_large");
    });

    test("uses default message 'Payload Too Large'", () => {
        expect(new PayloadTooLargeException().message).toBe("Payload Too Large");
    });

    test("uses custom message when provided — the enforcement layers embed actual and allowed byte counts", () => {
        const exception = new PayloadTooLargeException(
            "The request body of 600 bytes exceeds the 512-byte limit for this route."
        );

        expect(exception.message).toContain("600 bytes");
        expect(exception.message).toContain("512-byte limit");
    });

    test("sets name to PayloadTooLargeException", () => {
        expect(new PayloadTooLargeException().name).toBe("PayloadTooLargeException");
    });

    test("carries the minification-safe displayName", () => {
        expect(PayloadTooLargeException.displayName).toBe("PayloadTooLargeException");
    });

    test("is an instanceof HttpException", () => {
        expect(new PayloadTooLargeException()).toBeInstanceOf(HttpException);
    });

    test("stores a cause", () => {
        const root = new Error("body stream error");
        expect(new PayloadTooLargeException(undefined, { cause: root }).cause).toBe(root);
    });
});

describe("MalformedRouteParameterException (400)", () => {
    test("has 400 status code — a malformed path param is bad CLIENT input, not a server fault", () => {
        expect(new MalformedRouteParameterException("id").statusCode).toBe(HttpStatus.BAD_REQUEST);
    });

    test("has machine-readable code 'malformed_route_parameter'", () => {
        expect(new MalformedRouteParameterException("id").code).toBe("malformed_route_parameter");
    });

    test("exposes the offending parameter name for programmatic handling", () => {
        expect(new MalformedRouteParameterException("slug").parameterName).toBe("slug");
    });

    test("names the parameter in the message but does NOT echo the raw (unvalidated) bytes", () => {
        const exception = new MalformedRouteParameterException("id");

        expect(exception.message).toContain("'id'");
        expect(exception.message).toContain("percent-encoded UTF-8");
    });

    test("preserves the original decode error as cause for server-side diagnostics", () => {
        const root = new Error("URI malformed");
        expect(new MalformedRouteParameterException("id", { cause: root }).cause).toBe(root);
    });

    test("sets name to MalformedRouteParameterException", () => {
        expect(new MalformedRouteParameterException("id").name).toBe("MalformedRouteParameterException");
    });

    test("carries the minification-safe displayName", () => {
        expect(MalformedRouteParameterException.displayName).toBe("MalformedRouteParameterException");
    });

    test("is an instanceof HttpException", () => {
        expect(new MalformedRouteParameterException("id")).toBeInstanceOf(HttpException);
    });
});

describe("UnsafeRouteParameterException (400)", () => {
    test("has 400 status code — a forbidden character in a path param is bad CLIENT input", () => {
        expect(new UnsafeRouteParameterException("id", "an encoded path separator").statusCode).toBe(HttpStatus.BAD_REQUEST);
    });

    test("has machine-readable code 'unsafe_route_parameter' — distinct from 'malformed_route_parameter'", () => {
        expect(new UnsafeRouteParameterException("id", "a control character").code).toBe("unsafe_route_parameter");
    });

    test("exposes the offending parameter name", () => {
        expect(new UnsafeRouteParameterException("slug", "an encoded path separator").parameterName).toBe("slug");
    });

    test("names the parameter and the reason category in the message, but NOT the raw bytes", () => {
        const exception = new UnsafeRouteParameterException("id", "an encoded path separator (%2F or %5C)");

        expect(exception.message).toContain("'id'");
        expect(exception.message).toContain("encoded path separator");
    });

    test("sets name to UnsafeRouteParameterException", () => {
        expect(new UnsafeRouteParameterException("id", "a control character").name).toBe("UnsafeRouteParameterException");
    });

    test("carries the minification-safe displayName", () => {
        expect(UnsafeRouteParameterException.displayName).toBe("UnsafeRouteParameterException");
    });

    test("is an instanceof HttpException", () => {
        expect(new UnsafeRouteParameterException("id", "a control character")).toBeInstanceOf(HttpException);
    });
});

describe("NotAcceptableException (406)", () => {
    test("has 406 status code", () => {
        expect(new NotAcceptableException().statusCode).toBe(HttpStatus.NOT_ACCEPTABLE);
    });

    test("has machine-readable code 'not_acceptable'", () => {
        expect(new NotAcceptableException().code).toBe("not_acceptable");
    });

    test("uses default message 'Not Acceptable' when none is provided", () => {
        expect(new NotAcceptableException().message).toBe("Not Acceptable");
    });

    test("uses custom message when provided", () => {
        // Raised by `context.respondTo` and the route `.produces(...)` gate,
        // both of which may pass a descriptive message naming the offered types.
        expect(new NotAcceptableException("None of text/html, application/json could be produced.").message)
            .toBe("None of text/html, application/json could be produced.");
    });

    test("carries the cause through the options bag", () => {
        const root = new Error("negotiation failed");
        expect(new NotAcceptableException(undefined, { cause: root }).cause).toBe(root);
    });

    test("cause is undefined when no options bag is given", () => {
        // The base only assigns `cause` when it is explicitly present, so an
        // un-caused 406 must report `undefined` rather than a stray value.
        expect(new NotAcceptableException().cause).toBeUndefined();
    });

    test("static displayName is the class name (minification-safe diagnostics)", () => {
        // Read by `readConstructorName(...)` for error output; a mangled
        // production bundle would otherwise surface a single-letter name.
        expect(NotAcceptableException.displayName).toBe("NotAcceptableException");
    });

    test("instance name is the class name", () => {
        expect(new NotAcceptableException().name).toBe("NotAcceptableException");
    });

    test("is an instanceof HttpException", () => {
        expect(new NotAcceptableException()).toBeInstanceOf(HttpException);
    });
});

describe("TooManyRequestsException (429)", () => {
    test("has 429 status code", () => {
        expect(new TooManyRequestsException().statusCode).toBe(HttpStatus.TOO_MANY_REQUESTS);
    });

    test("has machine-readable code 'too_many_requests'", () => {
        expect(new TooManyRequestsException().code).toBe("too_many_requests");
    });

    test("uses default message 'Too Many Requests'", () => {
        expect(new TooManyRequestsException().message).toBe("Too Many Requests");
    });

    test("retryAfter defaults to null when not provided", () => {
        expect(new TooManyRequestsException().retryAfter).toBeNull();
    });

    test("retryAfter is null when explicitly passed as null", () => {
        expect(new TooManyRequestsException(null).retryAfter).toBeNull();
    });

    test("stores the retryAfter value in seconds when provided", () => {
        expect(new TooManyRequestsException(60).retryAfter).toBe(60);
    });

    test("uses custom message when provided", () => {
        expect(new TooManyRequestsException(null, "Slow down.").message).toBe("Slow down.");
    });

    test("sets name to TooManyRequestsException", () => {
        expect(new TooManyRequestsException().name).toBe("TooManyRequestsException");
    });

    test("is an instanceof HttpException", () => {
        expect(new TooManyRequestsException()).toBeInstanceOf(HttpException);
    });

    test("stores a cause", () => {
        const root = new Error("rate limiter error");
        expect(new TooManyRequestsException(null, undefined, { cause: root }).cause).toBe(root);
    });
});

describe("UnsupportedMediaTypeException (415)", () => {
    test("has 415 status code", () => {
        expect(new UnsupportedMediaTypeException().statusCode).toBe(HttpStatus.UNSUPPORTED_MEDIA_TYPE);
    });

    test("has machine-readable code 'unsupported_media_type'", () => {
        expect(new UnsupportedMediaTypeException().code).toBe("unsupported_media_type");
    });

    test("uses default message 'Unsupported Media Type'", () => {
        expect(new UnsupportedMediaTypeException().message).toBe("Unsupported Media Type");
    });

    test("mediaType defaults to null when not provided — the no-Content-Type-declared case", () => {
        expect(new UnsupportedMediaTypeException().mediaType).toBeNull();
    });

    test("mediaType is null when explicitly passed as null", () => {
        expect(new UnsupportedMediaTypeException(null).mediaType).toBeNull();
    });

    test("stores the offending media type when provided", () => {
        expect(new UnsupportedMediaTypeException("text/plain").mediaType).toBe("text/plain");
    });

    test("uses custom message when provided", () => {
        expect(new UnsupportedMediaTypeException(null, "JSON only here.").message).toBe("JSON only here.");
    });

    test("sets name to UnsupportedMediaTypeException", () => {
        expect(new UnsupportedMediaTypeException().name).toBe("UnsupportedMediaTypeException");
    });

    test("is an instanceof HttpException", () => {
        expect(new UnsupportedMediaTypeException()).toBeInstanceOf(HttpException);
    });

    test("stores a cause", () => {
        const root = new Error("content negotiation failure");
        expect(new UnsupportedMediaTypeException(null, undefined, { cause: root }).cause).toBe(root);
    });
});

describe("InternalServerErrorException (500)", () => {
    test("has 500 status code", () => {
        expect(new InternalServerErrorException().statusCode).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    });

    test("has machine-readable code 'internal_server_error'", () => {
        expect(new InternalServerErrorException().code).toBe("internal_server_error");
    });

    test("uses default message 'Internal Server Error'", () => {
        expect(new InternalServerErrorException().message).toBe("Internal Server Error");
    });

    test("uses custom message when provided", () => {
        expect(new InternalServerErrorException("Something broke.").message).toBe("Something broke.");
    });

    test("sets name to InternalServerErrorException", () => {
        expect(new InternalServerErrorException().name).toBe("InternalServerErrorException");
    });

    test("is an instanceof HttpException", () => {
        expect(new InternalServerErrorException()).toBeInstanceOf(HttpException);
    });

    test("stores a cause", () => {
        const root = new Error("db crash");
        expect(new InternalServerErrorException(undefined, { cause: root }).cause).toBe(root);
    });
});

describe("ServiceUnavailableException (503)", () => {
    test("has 503 status code", () => {
        expect(new ServiceUnavailableException().statusCode).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    });

    test("has machine-readable code 'service_unavailable'", () => {
        expect(new ServiceUnavailableException().code).toBe("service_unavailable");
    });

    test("uses default message 'Service Unavailable'", () => {
        expect(new ServiceUnavailableException().message).toBe("Service Unavailable");
    });

    test("retryAfter defaults to null when not provided", () => {
        expect(new ServiceUnavailableException().retryAfter).toBeNull();
    });

    test("retryAfter is null when explicitly passed as null", () => {
        expect(new ServiceUnavailableException(null).retryAfter).toBeNull();
    });

    test("stores the retryAfter value in seconds when provided", () => {
        expect(new ServiceUnavailableException(300).retryAfter).toBe(300);
    });

    test("uses custom message when provided", () => {
        expect(new ServiceUnavailableException(null, "Under maintenance.").message).toBe("Under maintenance.");
    });

    test("sets name to ServiceUnavailableException", () => {
        expect(new ServiceUnavailableException().name).toBe("ServiceUnavailableException");
    });

    test("is an instanceof HttpException", () => {
        expect(new ServiceUnavailableException()).toBeInstanceOf(HttpException);
    });

    test("stores a cause", () => {
        const root = new Error("dependency offline");
        expect(new ServiceUnavailableException(null, undefined, { cause: root }).cause).toBe(root);
    });
});

describe("instanceof hierarchy", () => {
    test("all typed exceptions are instanceof HttpException", () => {
        // `ValidationException` is intentionally absent from this
        // list — it lives in the Validation module and is
        // channel-agnostic, so it is NOT an HttpException. The
        // HTTP layer translates it to a 422 at the boundary via
        // `DefaultExceptionHandler.render()` rather than relying
        // on `instanceof HttpException` dispatch.
        const exceptions = [
            new BadRequestException(),
            new UnauthorisedException(),
            new ForbiddenException(),
            new NotFoundException(),
            new ConflictException(),
            new GoneException(),
            new PayloadTooLargeException(),
            new MalformedRouteParameterException("id"),
            new UnsafeRouteParameterException("id", "a control character"),
            new NotAcceptableException(),
            new TooManyRequestsException(),
            new InternalServerErrorException(),
            new ServiceUnavailableException(),
        ];

        for (const exception of exceptions)
        {
            expect(exception).toBeInstanceOf(HttpException);
            expect(exception).toBeInstanceOf(Error);
        }
    });

    test("typed exceptions are not instanceof each other", () => {
        const notFound = new NotFoundException();
        const badRequest = new BadRequestException();

        expect(notFound).not.toBeInstanceOf(BadRequestException);
        expect(badRequest).not.toBeInstanceOf(NotFoundException);
    });
});

describe("Http public export surface (main.ts)", () => {
    // The content-negotiation surface is only useful to userland if it is
    // reachable from the single public entry point. These assertions lock the
    // intended userland imports — `MediaType`, `AcceptHeader`, and
    // `NotAcceptableException` — and verify each barrel re-export points at the
    // *same* symbol as its deep import, so a renamed or accidentally-dropped
    // export breaks the build rather than silently shipping a smaller surface.
    test("re-exports the NotAcceptableException class as the canonical constructor", async () => {
        const httpPublicApi = await import("@voltis/modules/Http/main");

        expect(httpPublicApi.NotAcceptableException).toBe(NotAcceptableException);
        expect(new httpPublicApi.NotAcceptableException().statusCode).toBe(HttpStatus.NOT_ACCEPTABLE);
    });

    test("re-exports the MediaType const object with its negotiation values intact", async () => {
        const httpPublicApi = await import("@voltis/modules/Http/main");
        const { MediaType } = await import("@voltis/modules/Http/Enums/MediaType");

        expect(httpPublicApi.MediaType).toBe(MediaType);
        expect(httpPublicApi.MediaType.Json).toBe("application/json");
    });

    test("re-exports the AcceptHeader content-negotiation class", async () => {
        const httpPublicApi = await import("@voltis/modules/Http/main");
        const { AcceptHeader } = await import("@voltis/modules/Http/Headers/AcceptHeader");

        expect(httpPublicApi.AcceptHeader).toBe(AcceptHeader);
    });

    test("re-exports the PayloadTooLargeException class so userland can catch and map body-limit rejections", async () => {
        const httpPublicApi = await import("@voltis/modules/Http/main");

        expect(httpPublicApi.PayloadTooLargeException).toBe(PayloadTooLargeException);
        expect(new httpPublicApi.PayloadTooLargeException().statusCode).toBe(HttpStatus.PAYLOAD_TOO_LARGE);
    });

    test("re-exports the MalformedRouteParameterException class so userland can catch malformed-path-param rejections", async () => {
        const httpPublicApi = await import("@voltis/modules/Http/main");

        expect(httpPublicApi.MalformedRouteParameterException).toBe(MalformedRouteParameterException);
        expect(new httpPublicApi.MalformedRouteParameterException("id").statusCode).toBe(HttpStatus.BAD_REQUEST);
    });

    test("re-exports the UnsafeRouteParameterException class so userland can catch unsafe-path-param rejections", async () => {
        const httpPublicApi = await import("@voltis/modules/Http/main");

        expect(httpPublicApi.UnsafeRouteParameterException).toBe(UnsafeRouteParameterException);
        expect(new httpPublicApi.UnsafeRouteParameterException("id", "a control character").statusCode).toBe(HttpStatus.BAD_REQUEST);
    });

    test("re-exports the UnsafeInputKeyException class and the RequestInputSurface value set, so userland can map and read the refusal", async () => {
        const httpPublicApi = await import("@voltis/modules/Http/main");
        const { UnsafeInputKeyException } = await import("@voltis/modules/Http/Exceptions/UnsafeInputKeyException");
        const { RequestInputSurface } = await import("@voltis/modules/Http/Enums/RequestInputSurface");

        expect(httpPublicApi.UnsafeInputKeyException).toBe(UnsafeInputKeyException);
        expect(httpPublicApi.RequestInputSurface).toBe(RequestInputSurface);
        expect(httpPublicApi.RequestInputSurface.Query).toBe("query");
    });
});
