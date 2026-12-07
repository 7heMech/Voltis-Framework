import { describe, expect, test } from "bun:test";

import { ValidationFailedError } from "@voltis/modules/Client/Errors/ValidationFailedError";
import type { FieldErrorPath } from "@voltis/modules/Client/Types/FieldErrorPath";
import type { FieldErrors } from "@voltis/modules/Client/Types/FieldErrors";
import { VoltisClient } from "@voltis/modules/Client/VoltisClient";
import { FakeClientPage } from "@voltis/modules/Testing/Internal/Client/FakeClientPage";
import { ScriptedFetch } from "@voltis/modules/Testing/Internal/Client/ScriptedFetch";

/**
 * The paths a page reads a failed validation's messages by, read from
 * the type of the input it sent. A page reads `fields.title` and
 * `fields['attendees.0.email']` with the compiler's help, so a path its
 * input does not have, or a misspelled one, fails to compile rather
 * than reading `undefined` at run time. This file pins which paths an
 * input type gives, nested objects, lists and unions included, where
 * the type gives way to any path (a field it does not describe, an
 * index signature, a type that refers to itself), and that a page reads
 * the messages a `422` carried by those paths.
 *
 * Most cases are checked by the type-check (`bun run typecheck`): an
 * `IsExactly` field that is `true` only while the path union is the one
 * written, and an `@ts-expect-error` on each path that must be refused,
 * which fails the type-check if the path is ever accepted.
 */

/** `true` when the two types are the same type, and `false` otherwise, however close. */
type IsExactly<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;

type EventInput = {
    readonly title: string;
    readonly startsAt: string;
    readonly address: { readonly line1: string; readonly postcode: string };
    readonly tags: readonly string[];
    readonly attendees: readonly { readonly name: string; readonly email: string }[];
};

/** A client whose next answer is the `422` the framework sends when validation reports `errors`. */
function clientAnsweringValidationFailure(errors: Readonly<Record<string, readonly string[]>>): VoltisClient
{
    const scripted = new ScriptedFetch().answerJson(422, { code: "validation_failed", message: "422 The given data was invalid.", errors: errors });

    return new VoltisClient({ fetch: scripted.fetch, page: new FakeClientPage({ origin: "https://app.example.com", csrfToken: "csrf-token" }) });
}

describe("FieldErrorPath: the paths an input type gives", () =>
{
    test("a flat input gives each field by its name, and the empty path a check of the whole input reports at", () =>
    {
        type Paths = FieldErrorPath<{ readonly title: string; readonly size?: number }>;

        const exactly: IsExactly<Paths, "" | "title" | "size"> = true;

        // @ts-expect-error - `colour` is not a field of the input
        const notAField: Paths = "colour";

        void notAField;
        expect(exactly).toBe(true);
    });

    test("a nested object gives its own path and each of its fields' paths, and refuses a field it does not have", () =>
    {
        type Paths = FieldErrorPath<Pick<EventInput, "address">>;

        const exactly: IsExactly<Paths, "" | "address" | "address.line1" | "address.postcode"> = true;

        // @ts-expect-error - the address has no `line3`
        const unknownInnerField: Paths = "address.line3";

        void unknownInnerField;
        expect(exactly).toBe(true);
    });

    test("a list of values gives its own path and each item's index, and nothing below an item", () =>
    {
        type Paths = FieldErrorPath<Pick<EventInput, "tags">>;

        const exactly: IsExactly<Paths, "" | "tags" | `tags.${number}`> = true;
        const reported: Paths[] = ["tags", "tags.0", "tags.12"];

        // @ts-expect-error - an item is found by its index, not by a name
        const namedItem: Paths = "tags.first";

        // @ts-expect-error - a tag is text, so nothing is reported below it
        const belowItem: Paths = "tags.0.length";

        void namedItem;
        void belowItem;
        expect([exactly, reported]).toEqual([true, ["tags", "tags.0", "tags.12"]]);
    });

    test("a list of objects gives its own path, each item's index, and each item's fields", () =>
    {
        type Paths = FieldErrorPath<Pick<EventInput, "attendees">>;

        const exactly: IsExactly<Paths, "" | "attendees" | `attendees.${number}` | `attendees.${number}.name` | `attendees.${number}.email`> = true;

        // @ts-expect-error - an attendee has no `phone`
        const unknownItemField: Paths = "attendees.0.phone";

        void unknownItemField;
        expect(exactly).toBe(true);
    });

    test("lists and objects nested three levels deep are followed to their last field", () =>
    {
        type Paths = FieldErrorPath<{
            readonly events: readonly {
                readonly title: string;
                readonly attendees: readonly { readonly email: string }[];
            }[];
        }>;

        const reported: Paths[] = ["events", "events.0", "events.0.title", "events.0.attendees", "events.2.attendees.7", "events.2.attendees.7.email"];

        // @ts-expect-error - the path skips the attendee's index
        const missingIndex: Paths = "events.0.attendees.email";

        void missingIndex;
        expect(reported).toHaveLength(6);
    });

    test("a list of lists gives an index at each level", () =>
    {
        type Paths = FieldErrorPath<{ readonly grid: readonly (readonly number[])[] }>;

        const exactly: IsExactly<Paths, "" | "grid" | `grid.${number}` | `grid.${number}.${number}`> = true;

        expect(exactly).toBe(true);
    });

    test("an optional or nullable object or list is followed as if present, since the server reports its fields when it is sent", () =>
    {
        type Paths = FieldErrorPath<{
            readonly billing?: { readonly postcode: string } | null;
            readonly notes: readonly string[] | null;
        }>;

        const exactly: IsExactly<Paths, "" | "billing" | "billing.postcode" | "notes" | `notes.${number}`> = true;

        expect(exactly).toBe(true);
    });

    test("a mutable list and a tuple are followed as a read-only list is", () =>
    {
        type Paths = FieldErrorPath<{ readonly labels: string[]; readonly range: readonly [number, number] }>;

        const exactly: IsExactly<Paths, "" | "labels" | `labels.${number}` | "range" | `range.${number}`> = true;

        expect(exactly).toBe(true);
    });

    test("a union of input shapes gives the fields of every member, not only the fields they share", () =>
    {
        type Paths = FieldErrorPath<
            | { readonly kind: "card"; readonly cardNumber: string }
            | { readonly kind: "invoice"; readonly billing: { readonly email: string } }
        >;

        const exactly: IsExactly<Paths, "" | "kind" | "cardNumber" | "billing" | "billing.email"> = true;

        expect(exactly).toBe(true);
    });

    test("a field holding a union of a value and an object gives the object's fields", () =>
    {
        type Paths = FieldErrorPath<{ readonly location: string | { readonly city: string } }>;

        const exactly: IsExactly<Paths, "" | "location" | "location.city"> = true;

        expect(exactly).toBe(true);
    });

    test("a Date is one value, with nothing below it, and a field holding a function is left out, since JSON carries neither as fields", () =>
    {
        type Paths = FieldErrorPath<{ readonly startsAt: Date; readonly format: () => string; readonly title: string }>;

        const exactly: IsExactly<Paths, "" | "startsAt" | "title"> = true;

        // @ts-expect-error - a Date's methods are not paths the server reports
        const dateMethod: Paths = "startsAt.getTime";

        void dateMethod;
        expect(exactly).toBe(true);
    });
});

describe("FieldErrorPath: where the input type does not say what a field holds, any path below it is allowed", () =>
{
    test("an input type that names no field, as a call with no input type has, allows every path", () =>
    {
        const exactly: readonly [
            IsExactly<FieldErrorPath<Record<string, unknown>>, string>,
            IsExactly<FieldErrorPath<unknown>, string>,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the open domain this case pins
            IsExactly<FieldErrorPath<any>, string>,
        ] = [true, true, true];

        expect(exactly).toEqual([true, true, true]);
    });

    test("a field typed unknown allows any path below it, while its siblings are still checked", () =>
    {
        type Paths = FieldErrorPath<{ readonly title: string; readonly metadata: unknown }>;

        const exactly: IsExactly<Paths, "" | "title" | "metadata" | `metadata.${string}`> = true;

        // @ts-expect-error - the sibling field is still checked
        const misspelledSibling: Paths = "titel";

        void misspelledSibling;
        expect(exactly).toBe(true);
    });

    test("an object with an index signature allows any path below its own", () =>
    {
        type Paths = FieldErrorPath<{ readonly settings: Readonly<Record<string, boolean>> }>;

        const reported: Paths[] = ["settings", "settings.darkMode", "settings.0"];

        // @ts-expect-error - outside the object with the index signature, paths are still checked
        const outside: Paths = "preferences.darkMode";

        void outside;
        expect(reported).toEqual(["settings", "settings.darkMode", "settings.0"]);
    });

    test("an input sent as a list, which has no field names, allows every path", () =>
    {
        const exactly: IsExactly<FieldErrorPath<readonly { readonly id: number }[]>, string> = true;

        expect(exactly).toBe(true);
    });

    test("a type that refers to itself compiles, is checked for ten levels of nesting, and allows any path below them", () =>
    {
        // Each list and each object a field holds is one level, so the
        // fifth `children.0.` reaches the tenth level: its fields are
        // still checked, and the list below them is not followed.
        type CategoryInput = { readonly name: string; readonly children: readonly CategoryInput[] };
        type Paths = FieldErrorPath<CategoryInput>;

        const atTheTenthLevel: Paths = "children.0.children.1.children.2.children.3.children.4.name";
        const belowTheTenthLevel: Paths = "children.0.children.1.children.2.children.3.children.4.children.5.anything";

        // @ts-expect-error - at the tenth level, a misspelled field is still refused
        const misspelledAtTheTenthLevel: Paths = "children.0.children.1.children.2.children.3.children.4.nmae";

        // @ts-expect-error - near the top, a misspelled field is refused
        const misspelledNearTheTop: Paths = "children.0.nmae";

        void misspelledAtTheTenthLevel;
        void misspelledNearTheTop;
        expect([atTheTenthLevel, belowTheTenthLevel]).toEqual([
            "children.0.children.1.children.2.children.3.children.4.name",
            "children.0.children.1.children.2.children.3.children.4.children.5.anything",
        ]);
    });
});

describe("FieldErrors: the messages a page reads by those paths", () =>
{
    test("a page reads the messages of a nested field and of a list's item from a 422, by their paths", async () =>
    {
        // POST /action/calendar/events, refused for an attendee's address and a tag
        const client = clientAnsweringValidationFailure({
            "attendees.1.email": ["Must be a valid email address."],
            "tags.0": ["Must be at least 2 characters."],
        });
        const response = await client.post<undefined, EventInput>("/action/calendar/events", {
            title: "Launch",
            startsAt: "2026-12-07T10:00",
            address: { line1: "1 High Street", postcode: "AB1 2CD" },
            tags: ["x"],
            attendees: [{ name: "Ada", email: "ada@example.com" }, { name: "Grace", email: "not an address" }],
        });

        if (response.ok === true)
        {
            throw new Error("The 422 was read as a success.");
        }

        const fields: FieldErrors<EventInput> = response.error.fields;

        // @ts-expect-error - a misspelled path is refused where a page reads it
        const misspelled = fields["atendees.1.email"];

        void misspelled;
        expect([fields["attendees.1.email"], fields["tags.0"], fields.title]).toEqual([
            ["Must be a valid email address."],
            ["Must be at least 2 characters."],
            undefined,
        ]);
    });

    test("a field's messages are a read-only list or absent, so a page reads them with a fallback", () =>
    {
        const fields: FieldErrors<Pick<EventInput, "attendees">> = { "attendees.0.email": ["Required."] };
        const exactly: IsExactly<(typeof fields)["attendees.0.email"], readonly string[] | undefined> = true;

        expect([exactly, fields["attendees.0.email"] ?? [], fields.attendees ?? []]).toEqual([true, ["Required."], []]);
    });

    test("a call that names no input type reads any path, even a field the object it sent left out", async () =>
    {
        // The input type is never inferred from the object sent: the
        // server also reports a required field the object did not have,
        // and the page must be able to read it.
        const client = clientAnsweringValidationFailure({ startsAt: ["The starts at field is required."] });
        const response = await client.post("/action/calendar/events", { title: "Launch" });

        if (response.ok === true)
        {
            throw new Error("The 422 was read as a success.");
        }

        const exactly: IsExactly<FieldErrorPath<typeof response.error extends ValidationFailedError<infer InputType> ? InputType : never>, string> = true;

        expect([exactly, response.error.fields.startsAt]).toEqual([true, ["The starts at field is required."]]);
    });

    test("the failure a get() or delete() throws, which carries no input type, reads any path", () =>
    {
        const failure = new ValidationFailedError("The query was not valid.", { "filters.0.field": ["Unknown field."] });

        expect([failure.fields["filters.0.field"], failure.fields.anything]).toEqual([["Unknown field."], undefined]);
    });
});
