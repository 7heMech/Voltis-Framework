import { describe, expect, test } from "bun:test";

import { DecodedArrayBounds } from "@voltis/modules/Database/Drivers/DecodedArrayBounds";

describe("DecodedArrayBounds records the text of an array whose bounds a JavaScript array cannot hold", () => {
    test.each([
        ["a lower bound of 0", "[0:0]={owner}"],
        ["a negative lower bound", "[-2:-1]={a,b}"],
        ["one bound per dimension", "[0:0][1:2]={{a,b}}"],
        ["a second dimension's bound alone", "[1:1][3:4]={{a,b}}"],
    ])("%s is recorded for the array it decodes to", (_reason, serverText) => {
        const decodedArray = ["decoded"];

        DecodedArrayBounds.record(decodedArray, serverText);

        expect(DecodedArrayBounds.serverTextOf(decodedArray)).toBe(serverText);
        expect(DecodedArrayBounds.boundFormOf(decodedArray)).toBe(serverText);
    });

    test.each([
        ["an array with the default bounds", "{owner}"],
        ["a JSON array, which starts with a bracket but names no dimensions", "[1,2]"],
        ["a geometric value that starts with a bracket", "[(1,2),(3,4)]"],
        ["a bound with no equals sign after it", "[0:0]"],
        ["a dimension written with spaces", "[0 : 0]={owner}"],
    ])("%s records nothing", (_reason, serverText) => {
        const decodedArray = ["decoded"];

        DecodedArrayBounds.record(decodedArray, serverText);

        expect(DecodedArrayBounds.serverTextOf(decodedArray)).toBe(null);
        expect(DecodedArrayBounds.boundFormOf(decodedArray)).toBe(decodedArray);
    });

    test("a decoded value that is not an array records nothing, even beside a dimensions prefix", () => {
        const decodedDocument = { owner: true };

        DecodedArrayBounds.record(decodedDocument, "[0:0]={owner}");
        DecodedArrayBounds.record("[0:0]={owner}", "[0:0]={owner}");

        expect(DecodedArrayBounds.serverTextOf(decodedDocument)).toBe(null);
        expect(DecodedArrayBounds.serverTextOf("[0:0]={owner}")).toBe(null);
    });

    test("cells that are not objects have no text, and bind as themselves", () => {
        for (const cell of [null, "owner", 0, 1n, true])
        {
            expect(DecodedArrayBounds.serverTextOf(cell)).toBe(null);
            expect(DecodedArrayBounds.boundFormOf(cell)).toBe(cell);
        }
    });

    test("the text belongs to the array instance: an equal array decoded without bounds has none", () => {
        const boundedArray = ["owner"];
        const plainArray = ["owner"];

        DecodedArrayBounds.record(boundedArray, "[0:0]={owner}");

        expect(DecodedArrayBounds.serverTextOf(plainArray)).toBe(null);
    });

    test("carry() gives a copy the original's text, and gives nothing from an array without one", () => {
        const boundedArray = ["owner"];
        const boundedCopy = [...boundedArray];
        const plainCopy = ["owner"];

        DecodedArrayBounds.record(boundedArray, "[0:0]={owner}");
        DecodedArrayBounds.carry(boundedArray, boundedCopy);
        DecodedArrayBounds.carry(["owner"], plainCopy);

        expect(DecodedArrayBounds.serverTextOf(boundedCopy)).toBe("[0:0]={owner}");
        expect(DecodedArrayBounds.serverTextOf(plainCopy)).toBe(null);
    });
});
