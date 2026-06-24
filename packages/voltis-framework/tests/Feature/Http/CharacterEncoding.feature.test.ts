import { describe, expect, test } from "bun:test";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Character encoding across the assembled stack, over a real socket. The
 * framework is UTF-8 end to end, so this suite pins three properties of that
 * contract from the outside: multibyte text survives a request → response
 * round-trip byte-for-byte, every text response declares `charset=utf-8`, and
 * the framework never silently normalises wire data.
 *
 * `/echo` (POST) parses the JSON request body and writes it straight back, so a
 * single round-trip exercises both the inbound UTF-8 decode and the outbound
 * UTF-8 encode. `/resource` (GET) returns a fixed JSON body that never read a
 * request, pinning the charset declaration on the response side alone.
 */
describe("HTTP character encoding (feature)", () => {
    FeatureTestHarness.installIsolation();

    // A spread of UTF-8 hazards: a 2-byte accented char, 3-byte CJK, a 4-byte
    // astral emoji (a surrogate pair in memory), and a ZWJ-joined family emoji
    // that is several code points rendered as a single grapheme.
    const multibyteSample = {
        accented: "café",
        cjk: "こんにちは世界",
        emoji: "🌍",
        zwjFamily: "👨‍👩‍👧",
    };

    test("POST /echo round-trips multibyte UTF-8 (accents, CJK, astral + ZWJ emoji) byte-for-byte", async () => {
        const featureApp = await FeatureApp.serve("http-lifecycle");

        const response = await featureApp.fetch("/echo", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(multibyteSample),
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(multibyteSample);
    });

    test("POST /echo emits well-formed UTF-8 bytes on the wire under a charset=utf-8 Content-Type", async () => {
        const featureApp = await FeatureApp.serve("http-lifecycle");

        const response = await featureApp.fetch("/echo", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ globe: "🌍" }),
        });

        expect(response.headers.get("Content-Type")).toContain("charset=utf-8");

        // Decode the raw response bytes with a strict (fatal) UTF-8 decoder: if
        // the framework emitted anything that is not well-formed UTF-8 this
        // throws, so a green assertion pins that the wire bytes are valid UTF-8
        // — not merely that fetch's lenient parser coped with them.
        const rawBytes = new Uint8Array(await response.arrayBuffer());
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
        expect(JSON.parse(decoded)).toEqual({ globe: "🌍" });

        // U+1F30D 🌍 is exactly these four UTF-8 bytes, and they must appear
        // verbatim and contiguous in the response body — i.e. the emoji crossed
        // the wire as raw UTF-8, not escaped or transcoded.
        const globeUtf8 = new TextEncoder().encode("🌍");
        expect([...globeUtf8]).toEqual([0xf0, 0x9f, 0x8c, 0x8d]);
        expect(Buffer.from(rawBytes).includes(Buffer.from(globeUtf8))).toBe(true);
    });

    test("POST /echo preserves a decomposed combining sequence exactly — the framework does not silently normalise wire data", async () => {
        const featureApp = await FeatureApp.serve("http-lifecycle");

        // "e" + U+0301 COMBINING ACUTE ACCENT renders as "é" but is two code
        // points, distinct from the precomposed "é" (U+00E9). Written as escapes,
        // never pasted, so the two forms are not indistinguishable in source. If
        // anything in the stack ran String.prototype.normalize(), these two would
        // collapse and this case would fail.
        const decomposed = "e\u0301";
        const precomposed = "\u00e9";

        const response = await featureApp.fetch("/echo", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: decomposed }),
        });

        const echoed = (await response.json()) as { name: string };

        expect(echoed.name).toBe(decomposed);
        expect(echoed.name.length).toBe(2);
        expect(echoed.name).not.toBe(precomposed);
    });

    test("GET /resource declares charset=utf-8 on a response that never read a request body", async () => {
        const featureApp = await FeatureApp.serve("http-lifecycle");

        const response = await featureApp.fetch("/resource");

        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toContain("application/json");
        expect(response.headers.get("Content-Type")).toContain("charset=utf-8");
    });
});
