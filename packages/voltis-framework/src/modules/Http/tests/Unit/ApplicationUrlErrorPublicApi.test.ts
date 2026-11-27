import { describe, expect, test } from "bun:test";

import * as httpPublicApi from "@voltis/modules/Http/main";
import { InvalidApplicationUrlError } from "@voltis/modules/Http/Url/InvalidApplicationUrlError";

/**
 * `InvalidApplicationUrlError` is what a boot with a missing or malformed
 * `app.url` fails with, and what a link helper throws when asked for a
 * full URL while `app.url` is empty, as every link in a mail is. An
 * application maps it to a handler, or catches it, by its class, so the
 * class must be the one `voltis/http` exports.
 */
describe("InvalidApplicationUrlError on the voltis/http barrel", () =>
{
    test("the barrel exports the same class the URL generator throws", () =>
    {
        expect(httpPublicApi.InvalidApplicationUrlError).toBe(InvalidApplicationUrlError);
    });

    test("an error the generator throws is an instance of the exported class, with its code", () =>
    {
        const thrown: unknown = new InvalidApplicationUrlError("app.url is empty.");

        expect(thrown).toBeInstanceOf(httpPublicApi.InvalidApplicationUrlError);
        expect((thrown as InvalidApplicationUrlError).code).toBe("http-invalid-application-url");
    });
});
