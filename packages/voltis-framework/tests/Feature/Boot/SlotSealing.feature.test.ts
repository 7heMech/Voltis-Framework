import { describe, expect, test } from "bun:test";
import { SlotSealedError } from "#voltis/modules/Container/GlobalSlots/Errors/SlotSealedError";
import { Hash } from "#voltis/modules/Hashing/Hash";
import type { HashManager } from "#voltis/modules/Hashing/HashManager";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

// The seal treats the bound manager as an opaque box; a cast stub
// stands in for it — the write surface's behaviour, not hashing, is
// under test.
function makeStubHashManager(): HashManager
{
    return {} as unknown as HashManager;
}

// Slots bind once at boot; rebinding is for tests and must never happen
// on a request path. These tests pin the mechanical half of that rule:
// Application.run() seals every slot's write surface while the server
// is accepting requests, shutdown()'s settle reopens it, and a
// booted-but-not-serving app stays open because no request can be in
// flight yet.
describe("Slot write-seal across the serve lifecycle (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("while an app is serving, rebinding a slot-backed facade fails loud with SlotSealedError — and shutdown reopens the write surface", async () => {
        const servedApp = await FeatureApp.serve("minimal-app");

        // The server is accepting requests: a rebind here would swap
        // the manager under any in-flight request, so the seal rejects
        // it instead of letting it land silently.
        expect(() => Hash.bind(makeStubHashManager())).toThrow(SlotSealedError);

        await servedApp.shutdown();

        // Serving has ended — test stubbing is legitimate again.
        expect(() => Hash.bind(makeStubHashManager())).not.toThrow();
    });

    test("a booted-but-not-serving app leaves the write surface open — boot-time binds and pre-serve test stubbing keep working", async () => {
        await FeatureApp.boot("minimal-app");

        // No socket is bound, so no request can be in flight — the
        // hazard the seal guards against does not exist yet.
        expect(() => Hash.bind(makeStubHashManager())).not.toThrow();
    });
});
