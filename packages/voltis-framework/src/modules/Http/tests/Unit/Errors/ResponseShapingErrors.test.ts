import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { EmptyJsonResponseError } from "#voltis/modules/Http/Errors/EmptyJsonResponseError";
import { InvalidXmlNameError } from "#voltis/modules/Http/Errors/InvalidXmlNameError";
import { ResponseAlreadyFinalisedError } from "#voltis/modules/Http/Errors/ResponseAlreadyFinalisedError";
import { ResponseCycleError } from "#voltis/modules/Http/Errors/ResponseCycleError";
import { DefaultExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/DefaultExceptionHandler";
import { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
import { AsyncResourceOutputError } from "#voltis/modules/Http/Resources/Errors/AsyncResourceOutputError";
import { ResourceError } from "#voltis/modules/Http/Resources/Errors/ResourceError";
import { ResourceInvocationError } from "#voltis/modules/Http/Resources/Errors/ResourceInvocationError";
import { Resource } from "#voltis/modules/Http/Resources/Resource";
import { ViewRenderingUnavailableError } from "#voltis/modules/Http/View/Errors/ViewRenderingUnavailableError";
import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * The errors raised while a response is shaped — by a resource, by
 * `response.json()`, by `response.xml()`, by `response.view()`, or by a
 * listener registered for the response's finalisation too late — as one
 * catalogue: each carries the minification-safe name pair, a stable code,
 * its message and fields, and a cause; each is a programmer error that
 * extends `Error`, never `HttpException`, so the default handler answers
 * it with the generic 500 and shows the client none of its detail; and
 * each is exported, as the same class, from `voltis/http`. A row per
 * class; the completeness check fails when a class lands in one of the
 * errors directories without one.
 */

type ErrorCatalogueEntry = {
    readonly className: string;
    readonly errorClass: { readonly displayName: string };
    readonly expectedCode: string;
    readonly isResourceError: boolean;
    readonly construct: (cause?: unknown) => Error & { readonly code: string };
};

const ERROR_CATALOGUE: readonly ErrorCatalogueEntry[] = [
    {
        className: "ResourceInvocationError",
        errorClass: ResourceInvocationError,
        expectedCode: "http-resource-invocation",
        isResourceError: true,
        construct: (cause) => new ResourceInvocationError(cause === undefined ? undefined : { cause }),
    },
    {
        className: "AsyncResourceOutputError",
        errorClass: AsyncResourceOutputError,
        expectedCode: "http-resource-async-output",
        isResourceError: true,
        construct: (cause) => new AsyncResourceOutputError("PostResource", cause === undefined ? undefined : { cause }),
    },
    {
        className: "ResponseCycleError",
        errorClass: ResponseCycleError,
        expectedCode: "http-response-cycle",
        isResourceError: false,
        construct: (cause) => new ResponseCycleError("$.post.author.posts[0]", "$.post", cause),
    },
    {
        className: "EmptyJsonResponseError",
        errorClass: EmptyJsonResponseError,
        expectedCode: "http-response-empty-json",
        isResourceError: false,
        construct: (cause) => new EmptyJsonResponseError("undefined", cause === undefined ? undefined : { cause }),
    },
    {
        className: "InvalidXmlNameError",
        errorClass: InvalidXmlNameError,
        expectedCode: "http-response-invalid-xml-name",
        isResourceError: false,
        construct: (cause) => new InvalidXmlNameError("x><script>", false, cause === undefined ? undefined : { cause }),
    },
    {
        className: "ResponseAlreadyFinalisedError",
        errorClass: ResponseAlreadyFinalisedError,
        expectedCode: "http-response-already-finalised",
        isResourceError: false,
        construct: (cause) => new ResponseAlreadyFinalisedError(cause === undefined ? undefined : { cause }),
    },
    {
        className: "ViewRenderingUnavailableError",
        errorClass: ViewRenderingUnavailableError,
        expectedCode: "http-view-rendering-unavailable",
        isResourceError: false,
        construct: (cause) => new ViewRenderingUnavailableError(cause === undefined ? undefined : { cause }),
    },
];

const catalogueRows = ERROR_CATALOGUE.map((entry) => [entry.className, entry] as const);

/** The concrete error classes in an errors directory, read from the source tree. */
function errorClassesIn(directoryUrl: URL): string[]
{
    return readdirSync(fileURLToPath(directoryUrl))
        .filter((fileName) => fileName.endsWith(".ts"))
        .map((fileName) => fileName.slice(0, -".ts".length));
}

describe("the errors raised while a response is shaped", () => {
    describe("programmer errors, never HTTP-status responses", () => {
        test.each(catalogueRows)("%s is a real Error and no HttpException", (_, entry) => {
            const error = entry.construct();

            expect(error).toBeInstanceOf(Error);
            expect(error).not.toBeInstanceOf(HttpException);
        });

        test.each(catalogueRows)("%s is answered by the default handler with the generic 500, carrying none of its detail", async (_, entry) => {
            const context = testContext(new Request("https://voltis.test/posts", { headers: { Accept: "application/json" } }));

            await new DefaultExceptionHandler().render(entry.construct(new TypeError("underneath")), context);

            expect(context.response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(JSON.parse(await context.response.toBunResponse().text())).toEqual({
                code: "internal_server_error",
                message: "500 Internal Server Error",
            });
        });
    });

    describe("the ResourceError family", () => {
        test("the resource errors are ResourceErrors, so one { exceptions: [ResourceError] } mapping handles both", () => {
            for (const entry of ERROR_CATALOGUE.filter((catalogueEntry) => catalogueEntry.isResourceError))
            {
                expect(entry.construct()).toBeInstanceOf(ResourceError);
            }
        });

        test("json()'s errors stand apart from the family: a resource mapping does not catch them", () => {
            for (const entry of ERROR_CATALOGUE.filter((catalogueEntry) => catalogueEntry.isResourceError === false))
            {
                expect(entry.construct()).not.toBeInstanceOf(ResourceError);
            }
        });

        test("the base carries the minification-safe displayName", () => {
            expect(ResourceError.displayName).toBe("ResourceError");
        });
    });

    describe("the displayName and name pair", () => {
        // The reporter labels a log record with `name`, and `displayName`
        // survives a minified build; both match the class name.
        test.each(catalogueRows)("%s carries both", (_, entry) => {
            expect(Object.hasOwn(entry.errorClass, "displayName")).toBe(true);
            expect(entry.errorClass.displayName).toBe(entry.className);
            expect(entry.construct().name).toBe(entry.className);
        });
    });

    describe("machine-readable codes", () => {
        test.each(catalogueRows)("%s advertises its exact code", (_, entry) => {
            expect(entry.construct().code).toBe(entry.expectedCode);
        });

        test("codes are unique across the catalogue, so a log or an alert rule can match on one", () => {
            const codes = ERROR_CATALOGUE.map((entry) => entry.expectedCode);

            expect(new Set(codes).size).toBe(codes.length);
        });
    });

    describe("cause chaining", () => {
        test.each(catalogueRows)("%s keeps the cause it is given", (_, entry) => {
            const cause = new TypeError("the failure underneath");

            expect(entry.construct(cause).cause).toBe(cause);
        });

        test.each(catalogueRows.filter(([className]) => className !== "ResponseCycleError"))("%s has no cause when none is given", (_, entry) => {
            expect(Object.hasOwn(entry.construct(), "cause")).toBe(false);
        });
    });

    describe("messages and fields", () => {
        test("ResourceInvocationError names the call to make and the forms that keep the class", () => {
            expect(new ResourceInvocationError().message).toBe(
                "A resource's make(), collection() or page() ran without its class: call it on the class, as "
                + "UserResource.make(user). Passing make as a callback, as in items.map(UserResource.make), "
                + "detaches it from its class; use UserResource.collection(items) for a list, or "
                + "UserResource.page(page) for a page."
            );
        });

        test("AsyncResourceOutputError names the resource as a field and in its message, with the fix", () => {
            const error = new AsyncResourceOutputError("PostResource");

            expect(error.resourceName).toBe("PostResource");
            expect(error.message).toBe(
                "PostResource.toJson() returned a promise, which a response would send as {}. A resource "
                + "shapes values it already holds: resolve anything asynchronous, such as a signed URL or a lookup, "
                + "before calling make(), collection() or page(), and pass it in with the input."
            );
        });

        test("ResponseCycleError names both paths as fields and in its message, and points at resources", () => {
            const error = new ResponseCycleError("$.post.author.posts[0]", "$.post", new TypeError("cyclic"));

            expect(error.path).toBe("$.post.author.posts[0]");
            expect(error.referencedPath).toBe("$.post");
            expect(error.message).toBe(
                "response.json() was given a value with a cycle: $.post.author.posts[0] refers back to $.post, "
                + "which contains it, so the value has no JSON form. Shape the response with a Resource "
                + "(voltis/http), which builds fresh plain objects, instead of returning loaded objects as they are."
            );
        });

        test.each([
            ["undefined", "undefined"],
            ["function", "a function"],
            ["symbol", "a symbol"],
            ["to-json-result", "a value whose toJSON() returned undefined, a function or a symbol"],
        ] as const)("EmptyJsonResponseError for the %s kind names it as a field and in its message, with the fixes", (valueKind, description) => {
            const error = new EmptyJsonResponseError(valueKind);

            expect(error.valueKind).toBe(valueKind);
            expect(error.message).toBe(
                `response.json() was given ${description}, which JSON.stringify writes as nothing, so the response would `
                + "declare JSON and send an empty body that no client can parse. Pass the value the response should carry, "
                + "null for an empty JSON value, or use response.noContent() for a response with no body."
            );
        });

        test("ResponseAlreadyFinalisedError says the listener could never be called, and where to register it", () => {
            expect(new ResponseAlreadyFinalisedError().message).toBe(
                "context.onResponseFinalised() was called after this request's response had been finalised, so the "
                + "listener could never be called. Register it from middleware or from the handler, before the response "
                + "is returned."
            );
        });

        test("ViewRenderingUnavailableError says why response.view() cannot render, and what a test does about it", () => {
            expect(new ViewRenderingUnavailableError().message).toBe(
                "response.view() is unavailable because this response was built with no view renderer: the app runs "
                + "without the View module, or the response was built by hand. In a test, build the Context with a view renderer."
            );
        });
    });

    describe("the voltis/http barrel", () => {
        test.each(catalogueRows)("exports %s as the same class, so a mapping written against the barrel matches what is thrown", async (className, entry) => {
            const httpPublicApi: Record<string, unknown> = await import("#voltis/modules/Http/main");

            expect(httpPublicApi[className]).toBe(entry.errorClass);
        });

        test("exports Resource and the ResourceError base as the same classes", async () => {
            const httpPublicApi = await import("#voltis/modules/Http/main");

            expect(httpPublicApi.Resource).toBe(Resource);
            expect(httpPublicApi.ResourceError).toBe(ResourceError);
        });
    });

    describe("catalogue completeness", () => {
        test("the table covers every concrete error class in the Http errors directories, read from the source tree, both ways", () => {
            const classesInDirectories = [
                ...errorClassesIn(new URL("../../../Errors", import.meta.url)),
                ...errorClassesIn(new URL("../../../Resources/Errors", import.meta.url)).filter((className) => className !== "ResourceError"),
                ...errorClassesIn(new URL("../../../View/Errors", import.meta.url)),
            ].toSorted();

            expect(ERROR_CATALOGUE.map((entry) => entry.className).toSorted()).toEqual(classesInDirectories);
        });
    });
});
