import { describe, expect, test } from "bun:test";

import type { ConfigEnv, Plugin, UserConfig } from "vite";

import { InvalidVitePluginOptionsError } from "@voltis/modules/View/Vite/Errors/InvalidVitePluginOptionsError";
import { UnusableDevelopmentServerAddressError } from "@voltis/modules/View/Vite/Errors/UnusableDevelopmentServerAddressError";
import { voltis } from "@voltis/modules/View/Vite/Helpers/voltis";

/**
 * The address the plugin gives Vite's development server is written
 * into the hot file, and from there into every page's tags and content
 * security policy. A config naming port 0 asks Vite for any free port,
 * so no page could be pointed at the server, and the plugin refuses it
 * as the development server starts. A build and a preview start no
 * development server, so a port they never use does not stop them.
 */
const ENTRIES = ["shared/resources/main.ts"];

const STARTING_DEVELOPMENT_SERVER: ConfigEnv = { command: "serve", mode: "development" };
const BUILDING: ConfigEnv = { command: "build", mode: "production" };
const PREVIEWING: ConfigEnv = { command: "serve", mode: "production", isPreview: true };

/** What the plugin's config hook merges over `userConfig`, called as Vite calls it. */
function configFrom(plugin: Plugin, userConfig: UserConfig, environment: ConfigEnv): UserConfig
{
    const configHook = plugin.config;

    if (typeof configHook !== "function")
    {
        throw new Error("The plugin was expected to have a config hook written as a function.");
    }

    return configHook.call(undefined as never, userConfig, environment) as UserConfig;
}

function refusalFrom(work: () => unknown): unknown
{
    try
    {
        work();
    }
    catch (thrown)
    {
        return thrown;
    }

    throw new Error("The work was expected to throw.");
}

describe("the development server's address", () =>
{
    test("a config naming port 0 is refused as the development server starts, naming the address and why", () =>
    {
        const refusal = refusalFrom(() => configFrom(voltis({ entries: ENTRIES }), { server: { port: 0 } }, STARTING_DEVELOPMENT_SERVER));

        expect(refusal).toBeInstanceOf(UnusableDevelopmentServerAddressError);
        expect((refusal as UnusableDevelopmentServerAddressError).address).toBe("http://localhost:0");
        expect((refusal as Error).message).toBe(
            "The Vite development server's address, \"http://localhost:0\", names port 0, which asks for any free port " +
            "and is never the port a server listens on. Give it a fixed port with `server.port` in vite.config.ts, " +
            "or with --port, such as 5173."
        );
    });

    test("a port past the highest is refused as the development server starts, for not making a URL", () =>
    {
        const refusal = refusalFrom(() => configFrom(voltis({ entries: ENTRIES }), { server: { port: 65_536 } }, STARTING_DEVELOPMENT_SERVER));

        expect(refusal).toBeInstanceOf(UnusableDevelopmentServerAddressError);
        expect((refusal as Error).message).toContain("\"http://localhost:65536\", is not a URL.");
    });

    test.each([
        ["a build", BUILDING],
        ["a preview", PREVIEWING],
    ])("a config naming port 0 does not stop %s, which starts no development server", (_label, environment) =>
    {
        expect(() => configFrom(voltis({ entries: ENTRIES }), { server: { port: 0 } }, environment)).not.toThrow();
    });

    test.each([
        ["the port the config names", { server: { port: 5183 } }, "http://localhost:5183"],
        ["Vite's own port, when the config names none", {}, "http://localhost:5173"],
        ["https, when the config turns it on", { server: { port: 5183, https: {} } }, "https://localhost:5183"],
    ])("the development server is given %s", (_label, userConfig: UserConfig, origin) =>
    {
        const merged = configFrom(voltis({ entries: ENTRIES }), userConfig, STARTING_DEVELOPMENT_SERVER);

        expect(merged.server?.origin).toBe(origin);
        expect(merged.server?.strictPort).toBe(true);
    });

    test("a devServerUrl naming port 0 is refused when the plugin is made, as any address that is not one a page can load from is", () =>
    {
        const refusal = refusalFrom(() => voltis({ entries: ENTRIES, devServerUrl: "http://localhost:0" }));

        expect(refusal).toBeInstanceOf(InvalidVitePluginOptionsError);
        expect((refusal as Error).message).toBe(
            "voltis() in vite.config.ts was given options it cannot use: `devServerUrl` names port 0, which asks for any free port " +
            "and is never the port a server listens on."
        );
    });

    test("with a devServerUrl, pages load from that address, so the port Vite listens on is not checked", () =>
    {
        const plugin = voltis({ entries: ENTRIES, devServerUrl: "https://vite.example.test" });
        const merged = configFrom(plugin, { server: { port: 0 } }, STARTING_DEVELOPMENT_SERVER);

        expect(merged.server?.origin).toBe("https://vite.example.test");
    });
});
