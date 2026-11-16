import { describe, expect, test } from "bun:test";

import { Hasher } from "@voltis/modules/Hashing/Hasher";
import { SessionToken } from "@voltis/modules/Session/Internal/SessionToken";

/**
 * A session's ID is 256 random bits, carried only by the cookie; the
 * store holds its SHA-512 hash. These cases pin the shape of both, and
 * that a presented ID is refused before it is hashed or looked up unless
 * it is shaped like one the server issues.
 */

describe("SessionToken.issue()", () =>
{
    test("an ID is 32 bytes as unpadded base64url, and its hash is the SHA-512 of it in lowercase hex", () =>
    {
        const issued = SessionToken.issue();

        expect(issued.id).toMatch(/^[A-Za-z0-9_-]{43}$/u);
        expect(Buffer.from(issued.id, "base64url")).toHaveLength(32);
        expect(issued.hash).toMatch(/^[0-9a-f]{128}$/u);
        expect(issued.hash).toBe(Hasher.sha512(issued.id));
    });

    test("no two issued IDs are the same, and the hash never contains the ID", () =>
    {
        const ids = new Set<string>();

        for (let index = 0; index < 1_000; index += 1)
        {
            const issued = SessionToken.issue();

            expect(issued.hash).not.toContain(issued.id);
            ids.add(issued.id);
        }

        expect(ids.size).toBe(1_000);
    });
});

describe("SessionToken.hashOf()", () =>
{
    test("an ID shaped like an issued one is hashed as the store holds it", () =>
    {
        const issued = SessionToken.issue();

        expect(SessionToken.hashOf(issued.id)).toEqual({ outcome: "hashed", hash: issued.hash });
    });

    test("anything else is refused before it is hashed", () =>
    {
        const issued = SessionToken.issue();
        const MALFORMED: readonly string[] = [
            "",
            issued.id.slice(0, -1),
            `${issued.id}A`,
            `${issued.id.slice(0, -1)}=`,
            `${issued.id.slice(0, -1)}+`,
            `${issued.id.slice(0, -1)}/`,
            ` ${issued.id.slice(1)}`,
            `${issued.id.slice(0, -1)}\x00`,
            issued.hash,
            "a".repeat(10_000),
        ];

        for (const presented of MALFORMED)
        {
            expect([presented.slice(0, 20), SessionToken.hashOf(presented)]).toEqual([presented.slice(0, 20), { outcome: "malformed" }]);
        }
    });
});
