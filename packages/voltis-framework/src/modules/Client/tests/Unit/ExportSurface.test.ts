import { describe, expect, test } from "bun:test";

import * as clientBarrel from "@voltis/modules/Client/main";
import type {
    ClientPage,
    ClientRequestOptions,
    ClientResponse,
    ClientValidationFailure,
    FieldErrorPath,
    FieldErrors,
    OffsetPageEnvelope,
    PageEnvelope,
    VoltisClientOptions,
} from "@voltis/modules/Client/main";

/**
 * `voltis/client`, the one framework path a page's scripts import: the
 * client, the types a page writes against, and the errors it catches.
 */

// Compiled, never run: each type is importable and has the shape a page writes against.
const options: VoltisClientOptions = {};
const page: ClientPage = {
    location: { origin: "https://app.example.com" },
    document: {
        querySelector: () => null,
        createElement: () => ({ getAttribute: () => null, setAttribute: () => undefined }),
        head: null,
    },
};
const fields: FieldErrors<{ readonly title: string }> = { title: ["Required."] };
const fieldPath: FieldErrorPath<{ readonly attendees: readonly { readonly email: string }[] }> = "attendees.0.email";
const answer: ClientResponse<{ readonly id: number }> | ClientValidationFailure = { ok: true, status: 201, data: { id: 9 } };
const requestOptions: ClientRequestOptions = { signal: AbortSignal.abort() };
const keysetPage: ClientResponse<PageEnvelope<{ readonly id: number }>> = {
    ok: true,
    status: 200,
    data: { data: [{ id: 9 }], meta: { size: 1, count: 1, hasNext: false, hasPrevious: false, nextCursor: null, previousCursor: null } },
};
const numberedPage: OffsetPageEnvelope<{ readonly id: number }>["meta"]["lastPage"] = null;

describe("voltis/client export surface", () =>
{
    test("the runtime surface is exactly the client and its errors: an addition or a leak fails here", () =>
    {
        expect(Object.keys(clientBarrel).sort()).toEqual([
            "ClientError",
            "CrossOriginRequestError",
            "CsrfTokenUnavailableError",
            "EmailUnverifiedError",
            "RedirectedRequestError",
            "RequestFailedError",
            "RequestTimedOutError",
            "UnauthenticatedError",
            "ValidationFailedError",
            "VoltisClient",
        ]);
        expect([typeof options, page.location.origin, fields.title, fieldPath, answer.status]).toEqual(["object", "https://app.example.com", ["Required."], "attendees.0.email", 201]);
        expect([requestOptions.signal?.aborted, keysetPage.data.data[0]?.id, numberedPage]).toEqual([true, 9, null]);
    });
});
