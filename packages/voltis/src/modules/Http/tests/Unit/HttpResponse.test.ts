import { describe, expect, test } from "bun:test";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";

describe("HttpResponse", () => {
    describe("empty", () => {
        test("defaults to 204 No Content when called with no arguments", () => {
            // Locks in the 204 default — this is the idiomatic shape for DELETE
            // responses, fire-and-forget triggers, and webhook acknowledgements.
            const response = new HttpResponse();

            response.empty();

            expect(response.status).toBe(HttpStatus.NO_CONTENT);
            expect(response.body).toBeNull();
        });

        test("accepts an explicit status code for other no-body responses", () => {
            // 200 empty body is a valid shape too (e.g. PUT idempotent responses).
            const response = new HttpResponse();

            response.empty(HttpStatus.OK);

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.body).toBeNull();
        });

        test("returns `this` so it can be used as the final return of a handler", () => {
            const response = new HttpResponse();

            const returnedInstance = response.empty();

            expect(returnedInstance).toBe(response);
        });

        test("clears any previously-set body so a late-stage empty() cannot silently ship stale data", () => {
            const response = new HttpResponse();

            response.json({ earlier: "payload" });

            expect(response.body).not.toBeNull();

            response.empty();

            expect(response.body).toBeNull();
            expect(response.status).toBe(HttpStatus.NO_CONTENT);
        });
    });

    describe("noContent", () => {
        test("is a semantic alias for empty() with a 204 status", () => {
            // Userland should be able to pick `noContent()` for readability without
            // worrying about any behavioural difference from `empty()`. This test
            // locks the two into equivalent behaviour.
            const viaEmpty = new HttpResponse().empty();
            const viaNoContent = new HttpResponse().noContent();

            expect(viaEmpty.status).toBe(viaNoContent.status);
            expect(viaEmpty.body).toBe(viaNoContent.body);
            expect(viaEmpty.status).toBe(HttpStatus.NO_CONTENT);
            expect(viaEmpty.body).toBeNull();
        });

        test("returns `this` so it can be used as the final return of a handler", () => {
            const response = new HttpResponse();

            const returnedInstance = response.noContent();

            expect(returnedInstance).toBe(response);
        });
    });
});
