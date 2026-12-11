import { describe, expect, test } from "bun:test";

import { ErrorViewMap } from "#voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import { InvalidErrorViewMappingError } from "#voltis/modules/Http/ExceptionHandling/Errors/InvalidErrorViewMappingError";
import type { ErrorViewDefinitions } from "#voltis/modules/Http/ExceptionHandling/Types/ErrorViewDefinitions";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { html } from "#voltis/modules/View/Helpers/html";
import type { Template } from "#voltis/modules/View/Template";
import { View } from "#voltis/modules/View/View";

/**
 * The error views an application maps on its HTTP kernel are checked at
 * boot: each key is `default` or a status from 400 to 599 written as a
 * plain whole number, each value a view class, and no key mapped twice.
 * A status is rendered with its own view, else the `default` one, else
 * the built-in page.
 */

class NotFoundView extends View
{
    public render(): Template
    {
        return html`<p>not found</p>`;
    }
}

class ServerErrorView extends View
{
    public render(): Template
    {
        return html`<p>server error</p>`;
    }
}

class FallbackErrorView extends View
{
    public render(): Template
    {
        return html`<p>something went wrong</p>`;
    }
}

function refusalOf(definitions: Readonly<Record<string, unknown>>, startingMap: ErrorViewMap = ErrorViewMap.empty()): InvalidErrorViewMappingError
{
    return FailureCapture.thrown(() => startingMap.with(definitions as ErrorViewDefinitions), InvalidErrorViewMappingError);
}

describe("ErrorViewMap", () =>
{
    describe("the keys it takes", () =>
    {
        test.each(["400", "404", "599", "default"])("accepts %j", (mappingKey) =>
        {
            const map = ErrorViewMap.empty().with({ [mappingKey]: NotFoundView } as ErrorViewDefinitions);
            const status = mappingKey === "default" ? 500 : Number(mappingKey);

            expect(map.viewFor(status)).toBe(NotFoundView);
        });

        test.each([
            ["a status below 400", "399"],
            ["a status above 599", "600"],
            ["a success status", "200"],
            ["a leading zero", "0404"],
            ["a decimal point", "404.0"],
            ["an exponent", "4e2"],
            ["hexadecimal", "0x194"],
            ["a word", "notfound"],
            ["the empty key", ""],
            ["another case of default", "Default"],
            ["a padded status", " 404"],
            ["a signed status", "+404"],
            ["a full-width digit", "４０４"],
            ["__proto__", "__proto__"],
            ["constructor", "constructor"],
        ])("refuses %s, naming the key and what a key must be", (_label, mappingKey) =>
        {
            const refusal = refusalOf(Object.defineProperty({}, mappingKey, { value: NotFoundView, enumerable: true }));

            expect(refusal.code).toBe("http-invalid-error-view-mapping");
            expect(refusal.mappingKey).toBe(mappingKey);
            expect(refusal.message).toBe(
                `The errorViews entry '${mappingKey}' on the HTTP kernel cannot be used: its key must be 'default' or a status ` +
                "from 400 to 599, written as a whole number."
            );
        });

        test("the full-width digits are written as escapes, and are three characters", () =>
        {
            expect("４０４".length).toBe(3);
            expect("４".charCodeAt(0)).toBe(0xFF14);
        });
    });

    describe("the values it takes", () =>
    {
        test.each([
            ["an instance of a view", new NotFoundView()],
            ["a string", "NotFoundView"],
            ["null", null],
            ["undefined", undefined],
            ["a number", 404],
        ])("refuses %s, saying a view class is wanted", (_label, value) =>
        {
            const refusal = refusalOf({ 404: value });

            expect(refusal.mappingKey).toBe("404");
            expect(refusal.message).toContain("its value must be a view class, such as NotFoundView, and never an instance of one.");
        });
    });

    test("refuses a key mapped a second time across two calls, saying so", () =>
    {
        const refusal = refusalOf({ 404: ServerErrorView }, ErrorViewMap.empty().with({ 404: NotFoundView }));

        expect(refusal.mappingKey).toBe("404");
        expect(refusal.message).toContain("it is mapped more than once.");
    });

    describe("viewFor()", () =>
    {
        const map = ErrorViewMap.empty().with({ 404: NotFoundView, 500: ServerErrorView, default: FallbackErrorView });

        test("gives the status's own view before the default one", () =>
        {
            expect(map.viewFor(404)).toBe(NotFoundView);
            expect(map.viewFor(500)).toBe(ServerErrorView);
        });

        test("gives the default view for a status with none of its own", () =>
        {
            expect(map.viewFor(403)).toBe(FallbackErrorView);
        });

        test("gives null, the built-in page, when neither is mapped", () =>
        {
            expect(ErrorViewMap.empty().with({ 404: NotFoundView }).viewFor(403)).toBeNull();
            expect(ErrorViewMap.empty().viewFor(404)).toBeNull();
        });
    });

    test("with() leaves the map it was called on as it was", () =>
    {
        const original = ErrorViewMap.empty().with({ 404: NotFoundView });
        const extended = original.with({ 500: ServerErrorView });

        expect(original.viewFor(500)).toBeNull();
        expect(extended.viewFor(500)).toBe(ServerErrorView);
        expect(extended.viewFor(404)).toBe(NotFoundView);
    });
});
