import { describe, expect, test } from "bun:test";

import { FrontEndDevelopmentServerOrigin } from "@voltis/modules/View/Assets/FrontEndDevelopmentServerOrigin";

/**
 * The check every development server address passes, whoever wrote it:
 * the hot file, the plugin's `devServerUrl` option, and the address the
 * plugin builds from Vite's port. Port 0 asks for any free port, so no
 * server is ever listening on it, and a page pointed at it loads none
 * of its scripts.
 */
const PORT_ZERO_PROBLEM = "names port 0, which asks for any free port and is never the port a server listens on";

describe("FrontEndDevelopmentServerOrigin and port 0", () =>
{
    test.each([
        ["over http", "http://localhost:0"],
        ["over https", "https://localhost:0"],
        ["on an address", "http://127.0.0.1:0"],
        ["written with two zeros", "http://localhost:00"],
    ])("an address naming port 0 %s is refused for naming port 0, not for how it is written", (_label, candidate) =>
    {
        expect(FrontEndDevelopmentServerOrigin.problemWith(candidate)).toBe(PORT_ZERO_PROBLEM);
    });

    test.each([
        ["the lowest port", "http://localhost:1"],
        ["Vite's own port", "http://localhost:5173"],
        ["the highest port", "http://localhost:65535"],
        ["no port, which is the scheme's own", "http://localhost"],
    ])("an address on %s is accepted", (_label, candidate) =>
    {
        expect(FrontEndDevelopmentServerOrigin.problemWith(candidate)).toBeNull();
    });

    test("a port past the highest is refused as a URL no browser can parse, before the port is read", () =>
    {
        expect(FrontEndDevelopmentServerOrigin.problemWith("http://localhost:65536")).toBe("is not a URL");
    });
});

/**
 * Accepted only when the text is its own origin exactly: `http://` or
 * `https://`, a host and an optional port. Every other way out of the
 * check is a refusal, so text no named check catches is still refused,
 * by the last one.
 */
describe("FrontEndDevelopmentServerOrigin: what an origin is", () =>
{
    test.each([
        ["localhost on a port", "http://localhost:5173"],
        ["a host name over https with no port", "https://dev.example.test"],
        ["a host name on a port", "https://dev.example.test:8443"],
        ["an IPv4 address", "http://127.0.0.1:5173"],
        ["an IPv6 address", "http://[::1]:5173"],
        ["an international name in its ASCII form", "http://xn--nxasmq6b.example"],
    ])("%s is an origin", (_label, candidate) =>
    {
        expect(FrontEndDevelopmentServerOrigin.problemWith(candidate)).toBeNull();
    });

    test.each([
        ["nothing", "", "is empty"],
        ["more than 512 characters", `http://localhost:5173${"0".repeat(600)}`, "is longer than a server's address can be"],
        ["a space in the host", "http://local host:5173", "is not a URL"],
        ["a control character in the host", "http://localhost\u0007:5173", "is not a URL"],
        ["a policy written after it", "http://localhost:5173 ; script-src *", "is not a URL"],
        ["a semicolon after the port", "http://localhost:5173;", "is not a URL"],
        ["no scheme", "//localhost:5173", "is not a URL"],
        ["an encoded slash after the port", "http://localhost:5173%2f", "is not a URL"],
        ["a socket's scheme", "ws://localhost:5173", "does not start with http:// or https://"],
        ["a script's scheme", "javascript:alert(1)", "does not start with http:// or https://"],
        ["a file's scheme", "file:///etc/passwd", "does not start with http:// or https://"],
        ["a host with no scheme", "localhost:5173", "does not start with http:// or https://"],
        ["a user name and a password", "http://user:secret@localhost:5173", "holds a user name or a password"],
        ["a user name", "http://user@localhost:5173", "holds a user name or a password"],
        ["a path", "http://localhost:5173/app", "holds a path after the port"],
        ["a query", "http://localhost:5173?debug=1", "holds a query or a fragment"],
        ["a fragment", "http://localhost:5173#top", "holds a query or a fragment"],
    ])("text holding %s is refused for that reason", (_label, candidate, problem) =>
    {
        expect(FrontEndDevelopmentServerOrigin.problemWith(candidate)).toBe(problem);
    });

    test.each([
        ["in capitals", "HTTP://LOCALHOST:5173", "http://localhost:5173"],
        ["with a closing slash", "http://localhost:5173/", "http://localhost:5173"],
        ["with a lone question mark", "http://localhost:5173?", "http://localhost:5173"],
        ["naming http's own port", "http://localhost:80", "http://localhost"],
        ["naming https's own port", "https://localhost:443", "https://localhost"],
        ["with a space before it, which the URL parser drops", " http://localhost:5173", "http://localhost:5173"],
        ["with a newline after it, which the URL parser drops", "http://localhost:5173\n", "http://localhost:5173"],
        ["with a NUL after it, which the URL parser drops", "http://localhost:5173\u0000", "http://localhost:5173"],
        ["with a host a browser rewrites", "http://ex\u00e4mple.test", "http://xn--exmple-cua.test"],
    ])("an address written %s is refused by the last check, which names the origin it was read as", (_label, candidate, origin) =>
    {
        expect(FrontEndDevelopmentServerOrigin.problemWith(candidate)).toBe(`is not written exactly as its origin, ${origin}`);
    });
});
