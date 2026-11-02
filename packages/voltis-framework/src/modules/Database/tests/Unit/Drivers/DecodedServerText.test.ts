import { describe, expect, test } from "bun:test";

import { DecodedServerText } from "@voltis/modules/Database/Drivers/DecodedServerText";

describe("DecodedServerText keeps the server's text beside a value the driver could not decode whole", () => {
    test("the text recorded for a decoded value is the one read back for it", () => {
        const decodedArray = ["owner"];
        const decodedDocument = { scope: "safe" };

        DecodedServerText.record(decodedArray, "[0:0]={owner}");
        DecodedServerText.record(decodedDocument, '{"scope": "safe", "__proto__": {"role": "admin"}}');

        expect(DecodedServerText.serverTextOf(decodedArray)).toBe("[0:0]={owner}");
        expect(DecodedServerText.serverTextOf(decodedDocument)).toBe('{"scope": "safe", "__proto__": {"role": "admin"}}');
    });

    test("the text belongs to the value it was recorded for: an equal value has none", () => {
        DecodedServerText.record(["owner"], "[0:0]={owner}");

        expect(DecodedServerText.serverTextOf(["owner"])).toBe(null);
    });

    test("cells that are not objects have no text", () => {
        for (const cell of [null, undefined, "owner", 0, 1n, true])
        {
            expect(DecodedServerText.serverTextOf(cell)).toBe(null);
        }
    });

    test("carry() gives a copy the original's text, and gives nothing from a value without one", () => {
        const decodedDocument = { scope: "safe" };
        const documentCopy = { ...decodedDocument };
        const plainCopy = { scope: "safe" };

        DecodedServerText.record(decodedDocument, '{"scope": "safe", "__proto__": {}}');
        DecodedServerText.carry(decodedDocument, documentCopy);
        DecodedServerText.carry({ scope: "safe" }, plainCopy);

        expect(DecodedServerText.serverTextOf(documentCopy)).toBe('{"scope": "safe", "__proto__": {}}');
        expect(DecodedServerText.serverTextOf(plainCopy)).toBe(null);
    });
});
