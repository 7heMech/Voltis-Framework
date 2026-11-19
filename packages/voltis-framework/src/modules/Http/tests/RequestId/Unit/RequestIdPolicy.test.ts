import { describe, expect, test } from "bun:test";
import { InvalidRequestIdConfigError } from "@voltis/modules/Http/RequestId/Errors/InvalidRequestIdConfigError";
import { RequestIdPolicy } from "@voltis/modules/Http/RequestId/RequestIdPolicy";

/**
 * `RequestIdPolicy` is what the `http.requestId` block of `config/http.ts`
 * becomes: whether the server gives each request an id, and where that id
 * is shown to the client. The server, the kernel and the default exception
 * handler each act on one of its answers, so a block read wrongly here
 * would show an id the application turned off, or hide one it relies on.
 */

const UUID_VERSION_4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function answersOf(policy: RequestIdPolicy): { assigns: boolean; header: boolean; errors: boolean }
{
    return {
        assigns: policy.assignsIds,
        header: policy.sendsResponseHeader,
        errors: policy.showsIdOnErrorResponses,
    };
}

/** The error `RequestIdPolicy.fromConfig(configured)` throws, or a failure when it throws none. */
function refusalOf(configured: unknown): InvalidRequestIdConfigError
{
    try
    {
        RequestIdPolicy.fromConfig(configured);
    }
    catch (thrown)
    {
        if (thrown instanceof InvalidRequestIdConfigError)
        {
            return thrown;
        }

        throw thrown;
    }

    throw new Error(`fromConfig(${JSON.stringify(configured)}) was expected to throw, and did not.`);
}

describe("RequestIdPolicy", () => {
    describe("the standard policy", () => {
        test("gives every request an id and shows it in both places", () => {
            expect(answersOf(RequestIdPolicy.standard())).toEqual({ assigns: true, header: true, errors: true });
        });

        test("is what an application with no http.requestId block gets", () => {
            expect(answersOf(RequestIdPolicy.fromConfig(undefined))).toEqual({ assigns: true, header: true, errors: true });
        });

        test("is what an empty block gets — every setting left out takes its default, which is on", () => {
            expect(answersOf(RequestIdPolicy.fromConfig({}))).toEqual({ assigns: true, header: true, errors: true });
        });
    });

    describe("each setting", () => {
        test("responseHeader: false keeps the id and its place on error responses, and stops only the header", () => {
            expect(answersOf(RequestIdPolicy.fromConfig({ responseHeader: false })))
                .toEqual({ assigns: true, header: false, errors: true });
        });

        test("errorResponses: false keeps the id and the header, and stops only error responses showing it", () => {
            expect(answersOf(RequestIdPolicy.fromConfig({ errorResponses: false })))
                .toEqual({ assigns: true, header: true, errors: false });
        });

        test("enabled: false shows the id nowhere, whatever the other settings say — there is no id to show", () => {
            // A policy that answered "send the header" with no id to send
            // would have every consumer check for the id as well; the
            // policy answers for both, so one check is enough.
            expect(answersOf(RequestIdPolicy.fromConfig({ enabled: false, responseHeader: true, errorResponses: true })))
                .toEqual({ assigns: false, header: false, errors: false });
        });

        test("a setting written as true reads the same as one left out", () => {
            expect(answersOf(RequestIdPolicy.fromConfig({ enabled: true, responseHeader: true, errorResponses: true })))
                .toEqual(answersOf(RequestIdPolicy.standard()));
        });
    });

    describe("the id it makes", () => {
        test("is a version 4 UUID", () => {
            expect(RequestIdPolicy.standard().newRequestId()).toMatch(UUID_VERSION_4);
        });

        test("is new for every request — a thousand in a row never repeat", () => {
            const policy = RequestIdPolicy.standard();
            const requestIds = new Set(Array.from({ length: 1_000 }, () => policy.newRequestId()));

            expect(requestIds.size).toBe(1_000);
        });

        test("is null when requests are given no id", () => {
            expect(RequestIdPolicy.fromConfig({ enabled: false }).newRequestId()).toBeNull();
        });

        test("is still made when neither place shows it — the id is for the log records then", () => {
            const policy = RequestIdPolicy.fromConfig({ responseHeader: false, errorResponses: false });

            expect(policy.newRequestId()).toMatch(UUID_VERSION_4);
        });
    });

    describe("a block that cannot be read fails loud", () => {
        test.each([
            ["null", null],
            ["false", false],
            ["true", true],
            ["a string", "on"],
            ["a number", 1],
            ["an array", [true]],
        ])("%s is refused as not an object — the rejection names the shape a block has", (_, configured) => {
            const refusal = refusalOf(configured);

            expect(refusal.code).toBe("http-invalid-request-id-config");
            expect(refusal.message).toContain("it must be an object");
        });

        test.each([
            ["the text \"false\"", "false", "\"false\""],
            ["the text \"true\"", "true", "\"true\""],
            ["the number 0", 0, "0"],
            ["the number 1", 1, "1"],
            ["null", null, "null"],
        ])("a setting holding %s is refused as not a boolean — text that reads like one is never taken for it", (_, configuredValue, describedValue) => {
            for (const settingName of ["enabled", "responseHeader", "errorResponses"])
            {
                const refusal = refusalOf({ [settingName]: configuredValue });

                expect(refusal.message).toContain(`'${settingName}' must be true or false, but got ${describedValue}.`);
            }
        });

        test("a key the block does not have is refused by name, with the settings it does have — a mistyped setting is never ignored", () => {
            const refusal = refusalOf({ enabled: true, reponseHeader: false });

            expect(refusal.message).toContain("it has no setting named \"reponseHeader\"");
            expect(refusal.message).toContain("enabled, responseHeader, errorResponses");
        });

        test("the earlier single setting's name is refused too, not read as a block's key", () => {
            expect(refusalOf({ requestIds: false }).message).toContain("it has no setting named \"requestIds\"");
        });

        test("the error carries the minification-safe name pair", () => {
            const refusal = refusalOf(null);

            expect(refusal.name).toBe("InvalidRequestIdConfigError");
            expect(InvalidRequestIdConfigError.displayName).toBe("InvalidRequestIdConfigError");
        });
    });

    describe("prototype safety", () => {
        test("a setting on the block's prototype is not read — only the block's own keys are settings", () => {
            const blockWithInheritedSetting: object = Object.create({ enabled: false });

            expect(answersOf(RequestIdPolicy.fromConfig(blockWithInheritedSetting)))
                .toEqual({ assigns: true, header: true, errors: true });
        });
    });
});
