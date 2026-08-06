import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "bun:test";

import { PortInUseError } from "@voltis/modules/Server/Errors/PortInUseError";
import { ServerAlreadyRunningError } from "@voltis/modules/Server/Errors/ServerAlreadyRunningError";
import { ServerError } from "@voltis/modules/Server/Errors/ServerError";

/**
 * The Server module's public surface (`voltis/server`): the typed error
 * family `Application.run()` can throw into userland `main.ts`. The
 * barrel and the package export both exist so the family docblock's
 * promise — "userland can catch a single class" — is genuinely
 * importable, not aspirational.
 */
describe("Server module public API (voltis/server)", () => {
    test("the barrel re-exports the canonical error family by identity — ServerError, ServerAlreadyRunningError, PortInUseError", async () => {
        const serverPublicApi = await import("@voltis/modules/Server/main");

        // Identity, not shape: userland instanceof checks only work if
        // the barrel hands out the very same class references the
        // framework throws.
        expect(serverPublicApi.ServerError).toBe(ServerError);
        expect(serverPublicApi.ServerAlreadyRunningError).toBe(ServerAlreadyRunningError);
        expect(serverPublicApi.PortInUseError).toBe(PortInUseError);
    });

    test("package.json maps './server' to the module barrel, so userland 'voltis/server' imports resolve", () => {
        // Drift guard over the real package definition: the barrel alone
        // is unreachable from userland unless the export entry exists.
        const packageJsonPath = fileURLToPath(new URL("../../../../../package.json", import.meta.url));
        const packageDefinition = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
            readonly exports: Record<string, string>;
        };

        expect(packageDefinition.exports["./server"]).toBe("./src/modules/Server/main.ts");
    });

    test("a subclass that forgets its own name assignment still reports the family name — never a bare 'Error'", () => {
        // The base constructor defaults `name`, so even in a minified
        // bundle (where constructor identity survives but `.name`
        // assignments a subclass forgot do not exist) the family is
        // visible in logs and error output.
        class NamelessServerError extends ServerError
        {
        }

        const thrownError = new NamelessServerError("bind exploded");

        expect(thrownError.name).toBe("ServerError");
        expect(thrownError.message).toBe("bind exploded");
        expect(thrownError).toBeInstanceOf(ServerError);
    });

    test("each concrete error still reports its own specific name — the base default never overwrites a subclass's assignment", () => {
        const alreadyRunning = new ServerAlreadyRunningError({ existingPid: 4242, pidFilePath: "/srv/app/server.pid" });
        const portInUse = new PortInUseError({ hostname: "127.0.0.1", port: 80, cause: new Error("EADDRINUSE") });

        expect(alreadyRunning.name).toBe("ServerAlreadyRunningError");
        expect(portInUse.name).toBe("PortInUseError");
    });
});
