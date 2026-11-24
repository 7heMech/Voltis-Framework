import { describe, expect, test } from "bun:test";

import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";
import { GeneratedStubTypeChecker } from "@voltis/modules/Testing/Internal/TypeScript/GeneratedStubTypeChecker";
import { v } from "@voltis/modules/Validation/Helpers/v";
import { RequestValidation } from "@voltis/modules/Validation/Request/RequestValidation";
// Through the module's own entry, so the type-check fails if voltis/validation stops exporting it.
import type { InputMatchesRequest } from "@voltis/modules/Validation/main";

/*
 * `InputMatchesRequest` holds a type written for the browser, what a
 * page sends, to the request that validates it, field by field and
 * nested ones included, with the request's fields as JSON carries
 * them. Most of this file is checked by the compiler, not at run time:
 * a matching input type is written as an `InputMatchesRequest<…>` that
 * must compile, and each kind of mismatch, at the top level and nested,
 * under `@ts-expect-error`, which fails the type-check if the mismatch
 * is not refused. The test bodies only say what each group covers.
 *
 * The sentences a mismatch is reported with are pinned through the
 * real compiler, with `exactOptionalPropertyTypes` off as an app has it
 * and on as the framework has it; those cases are slow-gated.
 */
const slowTest = test.skipIf(slowTestsEnabled() === false);

export class EventRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title: v.string().required().min(2),
            location: v.string().optional(),
            status: v.enum(["draft", "published", "cancelled"] as const).default("draft"),
            capacity: v.number().optional().integer(),
            startsAt: v.instant().required(),
            day: v.localDate().optional().nullable(),
            tags: v.array(v.string().required()).optional(),
            attendees: v.array({ name: v.string().required(), email: v.string().required().email() }).optional(),
        });
    }
}

export class NestedRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            address: v.schema({ line1: v.string().required(), postcode: v.string().optional() }).required(),
            billing: v.schema({ line1: v.string().required() }).optional().nullable(),
            matrix: v.array(v.array(v.number().required()).required()).optional(),
            flags: v.array(v.boolean().required()).nullable(),
            duration: v.duration().optional(),
            when: v.zonedDateTime().optional(),
            agreed: v.boolean().required(),
        }).optional();
    }
}

type EventInput = {
    readonly title: string;
    readonly location?: string;
    readonly status?: "draft" | "published";
    readonly capacity?: number;
    readonly startsAt: string;
    readonly day?: string | null;
    readonly tags?: readonly string[];
    readonly attendees?: readonly { readonly name: string; readonly email: string }[];
};

type NestedInput = {
    address: { line1: string; postcode?: string };
    billing?: { line1: string } | null;
    matrix?: number[][];
    flags: boolean[] | null;
    duration?: string;
    when?: string;
    agreed: boolean;
};

// What matches: a narrower enum, a date as its text, mutable arrays, an
// interface-style type, and a required field the input leaves optional.
export type EventInputMatches = InputMatchesRequest<EventInput, EventRequest>;
export type MutableArraysMatch = InputMatchesRequest<Omit<EventInput, "tags"> & { tags?: string[] }, EventRequest>;
export type NestedInputMatches = InputMatchesRequest<NestedInput, NestedRequest>;
export type OptionalWhereRequiredMatches = InputMatchesRequest<Omit<NestedInput, "agreed"> & { agreed?: boolean }, NestedRequest>;

// A field the request validates and the input type lacks.
// @ts-expect-error -- "location is missing from the input type"
export type MissingField = InputMatchesRequest<Omit<EventInput, "location">, EventRequest>;

// A field in an array's items that the input type lacks.
// @ts-expect-error -- "attendees.*.email is missing from the input type"
export type NestedMissingField = InputMatchesRequest<Omit<EventInput, "attendees"> & { readonly attendees?: readonly { readonly name: string }[] }, EventRequest>;

// A field in a nested object that the input type lacks.
// @ts-expect-error -- "address.postcode is missing from the input type"
export type DeepMissingField = InputMatchesRequest<Omit<NestedInput, "address"> & { address: { line1: string } }, NestedRequest>;

// A field the input type has and the request does not validate.
// @ts-expect-error -- "notes is not validated by the request"
export type UnvalidatedField = InputMatchesRequest<EventInput & { readonly notes: string }, EventRequest>;

// A field in an array's items that the request does not validate.
// @ts-expect-error -- "attendees.*.role is not validated by the request"
export type NestedUnvalidatedField = InputMatchesRequest<Omit<EventInput, "attendees"> & { readonly attendees?: readonly { readonly name: string; readonly email: string; readonly role: string }[] }, EventRequest>;

// A method on the input type, which no request validates.
// @ts-expect-error -- "submit is not validated by the request"
export type MethodField = InputMatchesRequest<NestedInput & { submit: () => void }, NestedRequest>;

// A date sent as a number.
// @ts-expect-error -- "startsAt has a type the request does not accept"
export type DateAsNumber = InputMatchesRequest<Omit<EventInput, "startsAt"> & { readonly startsAt: number }, EventRequest>;

// A date as a Date object, which JSON sends as text the request reads, but the type is not text.
// @ts-expect-error -- "when has a type the request does not accept"
export type DateAsObject = InputMatchesRequest<Omit<NestedInput, "when"> & { when?: Date }, NestedRequest>;

// An enum value the request does not list.
// @ts-expect-error -- "status has a type the request does not accept"
export type WiderEnum = InputMatchesRequest<Omit<EventInput, "status"> & { readonly status?: "draft" | "archived" }, EventRequest>;

// null where the request does not take it.
// @ts-expect-error -- "title has a type the request does not accept"
export type NullWhereNotNullable = InputMatchesRequest<Omit<EventInput, "title"> & { readonly title: string | null }, EventRequest>;

// A union wider than the request's type.
// @ts-expect-error -- "agreed has a type the request does not accept"
export type WiderUnion = InputMatchesRequest<Omit<NestedInput, "agreed"> & { agreed: boolean | "yes" }, NestedRequest>;

// An array of arrays whose items are mistyped.
// @ts-expect-error -- "matrix.*.* has a type the request does not accept"
export type DeepMistypedItems = InputMatchesRequest<Omit<NestedInput, "matrix"> & { matrix?: string[][] }, NestedRequest>;

// A nested object sent as text.
// @ts-expect-error -- "address has a type the request does not accept"
export type ObjectAsText = InputMatchesRequest<Omit<NestedInput, "address"> & { address: string }, NestedRequest>;

// A nested object that may be null where the request's may not.
// @ts-expect-error -- "address has a type the request does not accept"
export type NullableObject = InputMatchesRequest<Omit<NestedInput, "address"> & { address: { line1: string; postcode?: string } | null }, NestedRequest>;

// A type that says nothing about its fields.
// @ts-expect-error -- "address has a type the request does not accept", and more
export type LooseRecord = InputMatchesRequest<Record<string, unknown>, NestedRequest>;

/** The probe a stub check compiles: one request, and one input type per case, each on its own line. */
const STUB_SOURCE = `import { RequestValidation, v } from "voltis/validation";
import type { InputMatchesRequest } from "voltis/validation";

export class EventRequest extends RequestValidation
{
    public override schema()
    {
        return v.schema({
            title: v.string().required().min(2),
            location: v.string().optional(),
            status: v.enum(["draft", "published", "cancelled"] as const).default("draft"),
            startsAt: v.instant().required(),
            attendees: v.array({ name: v.string().required(), email: v.string().required().email() }).optional(),
        });
    }
}

type EventInput = {
    readonly title: string;
    readonly location?: string;
    readonly status?: "draft" | "published";
    readonly startsAt: string;
    readonly attendees?: readonly { readonly name: string; readonly email: string }[];
};

export type Matches = InputMatchesRequest<EventInput, EventRequest>;
export type Renamed = InputMatchesRequest<Omit<EventInput, "location"> & { readonly place?: string }, EventRequest>;
export type Mistyped = InputMatchesRequest<Omit<EventInput, "startsAt"> & { readonly startsAt: number }, EventRequest>;
export type NestedRenamed = InputMatchesRequest<Omit<EventInput, "attendees"> & { readonly attendees?: readonly { readonly name: string; readonly mail: string }[] }, EventRequest>;
`;

describe("InputMatchesRequest", () =>
{
    test("an input type that matches its request compiles, a narrower enum and a required field left optional included", () =>
    {
        const matching: EventInputMatches = { title: "Launch", startsAt: "2026-11-23T09:00:00Z" };

        expect(matching.title).toBe("Launch");
    });

    test("each kind of mismatch is refused at the top level and nested, which the type-check of this file proves", () =>
    {
        expect(["missing", "unvalidated", "mistyped"]).toHaveLength(3);
    });

    describe("through the real compiler", () =>
    {
        slowTest.each([
            ["off, as an app has it", false],
            ["on, as the framework has it", true],
        ])("with exactOptionalPropertyTypes %s, each mismatch is named by its sentence and its path, and a matching type passes", async (_label, isExact) =>
        {
            const result = await new GeneratedStubTypeChecker().check(
                { "modules/Calendar/Interface/Requests/EventInputCheck.ts": STUB_SOURCE },
                { compilerOptions: { exactOptionalPropertyTypes: isExact } }
            );
            const diagnostics = result.outcome === "failed" ? result.diagnostics : "";

            expect(diagnostics).toContain("\"location is missing from the input type\"");
            expect(diagnostics).toContain("\"place is not validated by the request\"");
            expect(diagnostics).toContain("\"startsAt has a type the request does not accept\"");
            expect(diagnostics).toContain("\"attendees.*.email is missing from the input type\"");
            expect(diagnostics).toContain("\"attendees.*.mail is not validated by the request\"");
            expect(diagnostics).not.toContain("type 'EventInput'");
            expect(diagnostics.match(/error TS2344/gu)?.length).toBe(3);
        }, 60_000);
    });
});
