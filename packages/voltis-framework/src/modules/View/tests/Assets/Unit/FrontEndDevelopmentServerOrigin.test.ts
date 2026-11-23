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
