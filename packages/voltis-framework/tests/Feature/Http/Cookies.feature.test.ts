import { describe, expect, test } from "bun:test";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Black-box coverage of the assembled cookie surface driven over a real
 * loopback socket. The `http-cookies` fixture boots the full framework with the
 * Encryption module wired (a valid `APP_KEY`), so cookies are genuinely
 * encrypted / signed on the wire rather than handled by the no-crypto fallback.
 *
 * The fixture's routes set cookies on the response and read them back through
 * the request's decrypt / verify path, so every leg here crosses Http, Server,
 * Encryption and the kernel's flush at once — exactly the wiring a module-local
 * fake cannot reach. The `XSRF-TOKEN` name is in the fixture's `except` list,
 * so it round-trips plain.
 *
 * The smoke value the encrypted `session` cookie carries is the single
 * character "v"; the wire form must never contain that plaintext.
 */
describe("HTTP cookies over the wire (feature)", () =>
{
    FeatureTestHarness.installIsolation();

    // Pull exactly one Set-Cookie header for a given name from a Response. The
    // server emits one header per cookie (never comma-folded), so getSetCookie()
    // is the only correct way to read them back.
    function setCookieHeaderFor(response: Response, name: string): string
    {
        const header = response.headers.getSetCookie().find((entry) => entry.startsWith(`${name}=`));

        if (header === undefined)
        {
            throw new Error(
                `Expected a Set-Cookie header for '${name}', got: ${JSON.stringify(response.headers.getSetCookie())}`
            );
        }

        return header;
    }

    // The wire value of a Set-Cookie header is everything between `name=` and the
    // first `;` (or end of string) — the encrypted / signed / plain token the
    // browser would store and echo back.
    function wireValueOf(setCookieHeader: string, name: string): string
    {
        const withoutName = setCookieHeader.slice(`${name}=`.length);
        const semicolon = withoutName.indexOf(";");

        return semicolon === -1 ? withoutName : withoutName.slice(0, semicolon);
    }

    // Corrupt ONLY the authentication tag of a real encrypted envelope, leaving
    // the envelope structurally valid JSON. The cookie wire value is a
    // base64url-encoded JSON envelope (`{ v, alg, kid, iv, data, tag, purpose }`);
    // flipping a character inside the outer base64 blob would break JSON parsing
    // and fail before the crypto runs. Decoding, mutating the `tag` field, and
    // re-encoding instead produces a well-formed envelope whose ciphertext no
    // longer matches its tag — so the failure lands on the GCM tag check.
    function corruptEnvelopeAuthenticationTag(wireValue: string): string
    {
        const envelope = JSON.parse(Buffer.from(wireValue, "base64url").toString("utf8")) as { tag: string };
        const originalTag = envelope.tag;
        const corruptedTag = (originalTag[0] === "A" ? "B" : "A") + originalTag.slice(1);

        envelope.tag = corruptedTag;

        return Buffer.from(JSON.stringify(envelope), "utf8").toString("base64url");
    }

    // Corrupt ONLY the trailing MAC segment of a `vs1.<kid>.<value>.<mac>`
    // signed token, leaving the four-segment structure and the readable value
    // segment intact. The result is still a structurally-valid token, so the
    // verifier reaches the MAC comparison and rejects it there — distinct from
    // a malformed-structure reject.
    function corruptSignedTokenMac(token: string): string
    {
        const segments = token.split(".");
        const mac = segments[3];

        segments[3] = (mac[0] === "A" ? "B" : "A") + mac.slice(1);

        return segments.join(".");
    }

    describe("setting an encrypted cookie", () =>
    {
        test("response.cookie('session', 'v') emits a Set-Cookie whose value is encrypted, HttpOnly, SameSite=Lax, Path=/", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            const response = await app.fetch("/cookies/set-session");

            expect(response.status).toBe(200);

            const header = setCookieHeaderFor(response, "session");
            const wireValue = wireValueOf(header, "session");

            // The plaintext "v" must never appear on the wire — the manager
            // encrypts a non-excepted Auto cookie under the cookie purpose.
            expect(wireValue).not.toBe("v");
            expect(wireValue.length).toBeGreaterThan(1);
            expect(header).not.toContain("=v;");
            expect(header.endsWith("=v")).toBe(false);

            // The secure-by-default policy attributes the manager merges at flush.
            expect(header).toContain("HttpOnly");
            expect(header).toContain("SameSite=Lax");
            expect(header).toContain("Path=/");
        });
    });

    describe("reading an encrypted cookie back", () =>
    {
        test("the exact encrypted Set-Cookie value, echoed back as a Cookie header, decrypts to the original 'v'", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            // SET leg — capture the encrypted wire value the server produced.
            const setResponse = await app.fetch("/cookies/set-session");
            const wireValue = wireValueOf(setCookieHeaderFor(setResponse, "session"), "session");

            // READ leg — send that exact value back as the request's Cookie
            // header. The request decrypts it under the same purpose + name AAD.
            const readResponse = await app.fetch("/cookies/read-session", {
                headers: { Cookie: `session=${wireValue}` },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: "v" });
        });
    });

    describe("setting and reading a signed cookie", () =>
    {
        test("a .signed() cookie emits a readable vs1 token, and echoing it back verifies to the original value", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            const setResponse = await app.fetch("/cookies/set-signed");
            const header = setCookieHeaderFor(setResponse, "flag");
            const wireValue = wireValueOf(header, "flag");

            // A signed token is the readable scheme `vs1.<kid>.<value>.<mac>`
            // (Encryption's SignedTokenSerializer) — not encrypted, so the
            // base64url-encoded "on" is recoverable from the token by anyone.
            expect(wireValue.startsWith("vs1.")).toBe(true);
            expect(wireValue.split(".")).toHaveLength(4);

            const readResponse = await app.fetch("/cookies/read-signed", {
                headers: { Cookie: `flag=${wireValue}` },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: "on" });
        });
    });

    describe("setting and reading an excepted (plaintext) cookie", () =>
    {
        test("an excepted name (XSRF-TOKEN) is written verbatim and read back raw — no encryption applied", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            const setResponse = await app.fetch("/cookies/set-plain");
            const header = setCookieHeaderFor(setResponse, "XSRF-TOKEN");
            const wireValue = wireValueOf(header, "XSRF-TOKEN");

            // The name is in the fixture's `except` list, so its Auto protection
            // resolves to Plain — the value is the literal "csrf-123".
            expect(wireValue).toBe("csrf-123");

            const readResponse = await app.fetch("/cookies/read-plain", {
                headers: { Cookie: `XSRF-TOKEN=${wireValue}` },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: "csrf-123" });
        });
    });

    describe("expiring a cookie", () =>
    {
        test("response.expireCookie('session') emits a Set-Cookie with Max-Age=0 and an empty value", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            const response = await app.fetch("/cookies/expire-session");

            expect(response.status).toBe(200);

            const header = setCookieHeaderFor(response, "session");

            // Deletion is a plain, empty cookie with Max-Age=0 — the browser
            // drops the cookie it holds when it sees this.
            expect(header).toContain("Max-Age=0");
            expect(wireValueOf(header, "session")).toBe("");
        });
    });

    describe("a tampered encrypted cookie is treated as absent, never a 500", () =>
    {
        test("sending garbage under the 'session' name yields value:null and a 200, not an error", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            // Garbage that is not a valid encrypted envelope. The request's
            // decrypt fails, which the resolver models as `undefined` (absent) —
            // it must never throw and 500 the request. This is the contract that
            // keeps key rotation and attacker-supplied junk from logging users
            // out or crashing the app.
            const readResponse = await app.fetch("/cookies/read-session", {
                headers: { Cookie: "session=not-a-real-encrypted-payload" },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: null });
        });

        test("a genuine ciphertext with a corrupted authentication tag fails the AEAD check and reads as absent", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            // Produce a real encrypted envelope, then corrupt only the `tag`
            // field while leaving the envelope structurally valid JSON. This
            // reaches the actual AEAD tag verification (rather than failing
            // earlier on a malformed envelope, as the garbage case above does),
            // and the failed authentication still resolves to undefined —
            // value:null and a 200, never a throw. This is the integrity half of
            // the contract: a forged ciphertext is rejected, not trusted.
            const setResponse = await app.fetch("/cookies/set-session");
            const wireValue = wireValueOf(setCookieHeaderFor(setResponse, "session"), "session");

            const tampered = corruptEnvelopeAuthenticationTag(wireValue);
            expect(tampered).not.toBe(wireValue);

            const readResponse = await app.fetch("/cookies/read-session", {
                headers: { Cookie: `session=${tampered}` },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: null });
        });

        test("a signed cookie's value lifted under the 'session' name does not decrypt — cross-name replay is rejected", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            // The cookie NAME is bound as AAD on both encrypt and sign, so a
            // token valid under one name must not resolve under another. Take a
            // genuine `flag` signed token and replay it under `session`'s decrypt
            // path — it must read as absent.
            const setResponse = await app.fetch("/cookies/set-signed");
            const flagValue = wireValueOf(setCookieHeaderFor(setResponse, "flag"), "flag");

            const readResponse = await app.fetch("/cookies/read-session", {
                headers: { Cookie: `session=${flagValue}` },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: null });
        });
    });

    describe("reading a cookie the request never sent", () =>
    {
        test("reading 'session' with no Cookie header at all resolves to absent without touching the decrypt path", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            // No Cookie header. The request short-circuits to absent because the
            // raw value is missing — the resolver's decrypt is never invoked.
            // This is a distinct path from the tampered cases above (which DO
            // reach decrypt and fail there); both surface as value:null + 200,
            // so this case pins the "nothing was sent" branch rather than the
            // "something was sent but did not decrypt" branch.
            const readResponse = await app.fetch("/cookies/read-session");

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: null });
            // A read must never queue an outbound cookie of its own.
            expect(readResponse.headers.getSetCookie()).toEqual([]);
        });

        test("reading the signed 'flag' with no Cookie header resolves to absent", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            const readResponse = await app.fetch("/cookies/read-signed");

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: null });
        });

        test("a present-but-empty 'session=' cookie is undecryptable and resolves to absent, not a 500", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            // An empty value is sent (the name IS present), so the decrypt path
            // runs on the empty string and fails — the stability contract is that
            // this is absent, never a thrown 500.
            const readResponse = await app.fetch("/cookies/read-session", {
                headers: { Cookie: "session=" },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: null });
        });

        test("a very long undecryptable value resolves to absent without crashing the request", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            // 3 KB of junk — comfortably under the server's request-header limit,
            // so it reaches the cookie decrypt path rather than being rejected at
            // the socket. The decrypt fails and the cookie reads as absent.
            const longGarbage = "x".repeat(3000);

            const readResponse = await app.fetch("/cookies/read-session", {
                headers: { Cookie: `session=${longGarbage}` },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: null });
        });
    });

    describe("a tampered signed cookie is treated as absent, never a 500", () =>
    {
        test("a signed token with a corrupted MAC fails verification while its readable value stays visible — the MAC check is what rejects it", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            // A signed token is `vs1.<kid>.<base64url value>.<mac>`. Corrupt ONLY
            // the final MAC segment, leaving the structure (4 dot-segments) and
            // the readable value intact. The value segment still base64url-decodes
            // to the original "on" — so this proves the rejection comes from the
            // MAC verification, not from a malformed-structure reject: the
            // plaintext was right there to read, yet the cookie reads as absent
            // because its signature no longer matches.
            const setResponse = await app.fetch("/cookies/set-signed");
            const token = wireValueOf(setCookieHeaderFor(setResponse, "flag"), "flag");

            const segments = token.split(".");
            expect(segments).toHaveLength(4);
            // Sanity: the value segment is the readable "on", unencrypted.
            expect(Buffer.from(segments[2], "base64url").toString("utf8")).toBe("on");

            const tampered = corruptSignedTokenMac(token);
            expect(tampered).not.toBe(token);

            const readResponse = await app.fetch("/cookies/read-signed", {
                headers: { Cookie: `flag=${tampered}` },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: null });
        });

        test("garbage that is not a vs1 token at all fails the signed read and resolves to absent", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            // The signed-verify path must reject a value that is not even a
            // structurally-valid vs1 token — absent, never a throw.
            const readResponse = await app.fetch("/cookies/read-signed", {
                headers: { Cookie: "flag=not-a-vs1-token" },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: null });
        });

        test("an encrypted 'session' envelope replayed under the signed 'flag' read does not verify — encryption and signing are separate schemes", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            // An encrypted envelope is not a signed token. Lifting a genuine
            // `session` ciphertext and feeding it to the signed-verify path for
            // `flag` must fail — the two schemes are distinct, so a value from
            // one is never trusted by the other.
            const setResponse = await app.fetch("/cookies/set-session");
            const encryptedValue = wireValueOf(setCookieHeaderFor(setResponse, "session"), "session");

            const readResponse = await app.fetch("/cookies/read-signed", {
                headers: { Cookie: `flag=${encryptedValue}` },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: null });
        });
    });

    describe("duplicate cookie names in the request header resolve first-wins", () =>
    {
        test("a valid 'session' followed by a junk duplicate decrypts to the first value", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            const setResponse = await app.fetch("/cookies/set-session");
            const validValue = wireValueOf(setCookieHeaderFor(setResponse, "session"), "session");

            // Two `session` pairs: the genuine ciphertext first, junk second. The
            // parser is first-wins, so the genuine value is the one decrypted.
            const readResponse = await app.fetch("/cookies/read-session", {
                headers: { Cookie: `session=${validValue}; session=tampered-duplicate` },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: "v" });
        });

        test("a junk 'session' followed by the valid duplicate resolves to absent — the first (junk) pair wins, proving ordering, not value-matching", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            const setResponse = await app.fetch("/cookies/set-session");
            const validValue = wireValueOf(setCookieHeaderFor(setResponse, "session"), "session");

            // Same two values as the previous case, order swapped. If the parser
            // were "valid-wins" rather than "first-wins" this would still decrypt
            // to "v"; it resolves to absent instead, which pins that the FIRST
            // pair is the one taken regardless of whether it decrypts.
            const readResponse = await app.fetch("/cookies/read-session", {
                headers: { Cookie: `session=tampered-duplicate; session=${validValue}` },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: null });
        });
    });

    describe("a malformed Cookie header degrades to cookieless rather than 500ing", () =>
    {
        test("a Cookie header with no '=' yields no cookies, so 'session' reads as absent with a 200", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            // A header with no name=value pair is malformed. The parser's
            // tolerance contract drops it and treats the request as cookieless —
            // the read is absent, the response is 200, never a parser throw.
            const readResponse = await app.fetch("/cookies/read-session", {
                headers: { Cookie: "garbage-with-no-equals-sign" },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: null });
        });
    });

    describe("an excepted (plaintext) cookie round-trips its value verbatim", () =>
    {
        test("a unicode value (emoji, combining accent, non-Latin) survives the excepted round-trip byte-for-byte", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            // The excepted name is returned raw on both legs, so a value far
            // outside the cookie-octet set must survive unchanged. The wire is
            // percent-encoded on the way out and decoded on the way back; the
            // resolved value the controller sees is the original string.
            const unicodeValue = "🙂-café-Ω";

            const readResponse = await app.fetch("/cookies/read-plain", {
                headers: { Cookie: `XSRF-TOKEN=${encodeURIComponent(unicodeValue)}` },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: unicodeValue });
        });

        test("an empty excepted value resolves to the empty string, distinct from an absent cookie's null", async () =>
        {
            const app = await FeatureApp.serve("http-cookies");

            // The cookie IS present with an empty value. Because the name is
            // excepted, it is returned raw — the empty string, NOT null. This
            // pins that "present and empty" is observably different from "absent"
            // on the plaintext path.
            const readResponse = await app.fetch("/cookies/read-plain", {
                headers: { Cookie: "XSRF-TOKEN=" },
            });

            expect(readResponse.status).toBe(200);
            expect(await readResponse.json()).toEqual({ value: "" });
        });
    });
});
