import { describe, expect, test } from "bun:test";

import { ReachableServerUrl } from "#voltis/modules/Console/ServerControl/ReachableServerUrl";

/**
 * A server listening on every address records the address it bound,
 * which no browser can open, so the commands that show or probe a
 * server's address put `127.0.0.1` in its place. Any other host is the
 * one the server was given, and is kept as it is.
 */

describe("ReachableServerUrl", () =>
{
    test.each([
        ["every IPv4 address", "http://0.0.0.0:8080", "http://127.0.0.1:8080/"],
        ["every IPv6 address", "http://[::]:8080", "http://127.0.0.1:8080/"],
        ["every address over https", "https://0.0.0.0:8443/", "https://127.0.0.1:8443/"],
        ["every address with no port", "http://0.0.0.0", "http://127.0.0.1/"],
    ])("%s is shown as 127.0.0.1, with the port kept", (_label, serverUrl, reachableUrl) =>
    {
        expect(ReachableServerUrl.of(serverUrl)).toBe(reachableUrl);
    });

    test.each([
        ["the loopback address", "http://127.0.0.1:8080"],
        ["a named host", "http://shop.test:8080/"],
        ["localhost", "http://localhost:3000"],
        ["an IPv6 loopback", "http://[::1]:8080"],
        ["an address that only starts like every address", "http://0.0.0.1:8080"],
    ])("%s is kept exactly as given", (_label, serverUrl) =>
    {
        expect(ReachableServerUrl.of(serverUrl)).toBe(serverUrl);
    });

    test.each(["", "not a url", "0.0.0.0:8080"])("text that is not a URL (%p) is returned unchanged, for the caller to show", (serverUrl) =>
    {
        expect(ReachableServerUrl.of(serverUrl)).toBe(serverUrl);
    });
});
