import { describe, expect, test } from "bun:test";

import * as clientBarrel from "@voltis/modules/Client/main";
import type { ClientPage, ClientResponse, ClientValidationFailure, FieldErrors, VoltisClientOptions } from "@voltis/modules/Client/main";

/**
 * `voltis/client`, the one framework path a page's scripts import: the
 * client, the types a page writes against, and the errors it catches.
 */

// Compiled, never run: each type is importable and has the shape a page writes against.
const options: VoltisClientOptions = {};
const page: ClientPage = { location: { origin: "https://app.example.com" }, document: { querySelector: () => null } };
const fields: FieldErrors<{ readonly title: string }> = { title: ["Required."] };
const answer: ClientResponse<{ readonly id: number }> | ClientValidationFailure = { ok: true, status: 201, data: { id: 9 } };

describe("voltis/client export surface", () =>
{
    test("the runtime surface is exactly the client and its errors: an addition or a leak fails here", () =>
    {
        expect(Object.keys(clientBarrel).sort()).toEqual([
            "ClientError",
            "CrossOriginRequestError",
            "RedirectedRequestError",
            "RequestFailedError",
            "ValidationFailedError",
            "VoltisClient",
        ]);
        expect([typeof options, page.location.origin, fields.title, answer.status]).toEqual(["object", "https://app.example.com", ["Required."], 201]);
    });
});
