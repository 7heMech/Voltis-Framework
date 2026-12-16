import { describe, expect, test } from "bun:test";

import type { FieldErrorPath } from "#voltis/modules/Client/main";
import { v } from "#voltis/modules/Validation/Helpers/v";
// Through the module's own entry, so the type-check fails if voltis/validation stops exporting it.
import type { SchemaErrorPath } from "#voltis/modules/Validation/main";

/**
 * A failed validation's messages travel from the server's validator to
 * the page under the paths the validator reports them at. The server
 * types those paths from the schema (`SchemaErrorPath`) and the browser
 * from the input type the page sends (`FieldErrorPath`), since the
 * browser's code cannot import the schema. This guard holds the two
 * to each other.
 *
 * - **By the compiler:** for a schema and the input type that matches
 *   it, every path the server can report is one the page can read, and
 *   no other. A change to how either side builds its paths fails the
 *   type-check.
 * - **At run time:** the real validator is run on input with mistakes
 *   in nested objects and in lists, and the paths it reports are the
 *   ones written against the client's type.
 */

/** `true` when a value of `Reported` can be read as `Readable`. */
type Fits<Reported, Readable> = [Reported] extends [Readable] ? true : false;

/** `true` when each type can be read as the other. */
type Agrees<Left, Right> = Fits<Left, Right> extends true ? Fits<Right, Left> : false;

const eventSchema = v.schema({
    title: v.string().required().min(2),
    address: v.schema({
        line1: v.string().required(),
        postcode: v.string().required().min(5),
    }),
    tags: v.array(v.string().required().min(2)),
    attendees: v.array({
        name: v.string().required(),
        email: v.string().required().email(),
    }),
    sessions: v.array({
        title: v.string().required(),
        speakers: v.array({
            email: v.string().required().email(),
        }),
    }),
});

/** The input a page sends for `eventSchema`, written as a page writes it, in a plain type file. */
type EventInput = {
    readonly title: string;
    readonly address: { readonly line1: string; readonly postcode: string };
    readonly tags: readonly string[];
    readonly attendees: readonly { readonly name: string; readonly email: string }[];
    readonly sessions: readonly {
        readonly title: string;
        readonly speakers: readonly { readonly email: string }[];
    }[];
};

// Compiled, never run: accepts `true` only while the server's paths and the page's paths are the same.
export const errorPathsAgree: Agrees<SchemaErrorPath<typeof eventSchema["shape"]>, FieldErrorPath<EventInput>> = true;

describe("the paths a page reads a failed validation by agree with the paths the server's validator reports", () =>
{
    test("mistakes in a nested object, a list of values, a list of objects and a list inside a list are reported at paths the page's type reads", async () =>
    {
        const outcome = await eventSchema.validateWithoutThrow({
            title: "Launch",
            address: { line1: "1 High Street", postcode: "AB1" },
            tags: ["conference", "x"],
            attendees: [{ name: "Ada", email: "ada@example.com" }, { name: "Grace", email: "not an address" }],
            sessions: [{ title: "Opening", speakers: [{ email: "lin@example.com" }, { email: "also not an address" }] }],
        });

        if (outcome.success === true)
        {
            throw new Error("The input with mistakes was accepted.");
        }

        // The type of this list is the page's: a path the validator reports that the page cannot read fails here.
        const readablePaths: readonly FieldErrorPath<EventInput>[] = [
            "address.postcode",
            "attendees.1.email",
            "sessions.0.speakers.1.email",
            "tags.1",
        ];

        expect(Object.keys(outcome.errors.all()).sort()).toEqual([...readablePaths]);
    });

    test("a check of the whole input is reported at the empty path, which the page's type reads", async () =>
    {
        const datesSchema = v.schema({
            startsAt: v.string().required(),
            endsAt: v.string().required(),
        }).refine((dates) => dates.endsAt > dates.startsAt, { message: "The end must come after the start." });

        const outcome = await datesSchema.validateWithoutThrow({ startsAt: "2026-12-07", endsAt: "2026-12-01" });

        if (outcome.success === true)
        {
            throw new Error("The dates in the wrong order were accepted.");
        }

        const readablePaths: readonly FieldErrorPath<{ readonly startsAt: string; readonly endsAt: string }>[] = [""];

        expect(Object.keys(outcome.errors.all())).toEqual([...readablePaths]);
        expect(outcome.errors.all()[""]).toEqual(["The end must come after the start."]);
    });
});
