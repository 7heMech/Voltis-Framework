import { describe, expect, test } from "bun:test";

import { PooledConnectionState } from "#voltis/modules/Database/Types/PooledConnectionState";

describe("PooledConnectionState", () => {
    describe("as-const shape", () => {
        test("every lifecycle stage has a member with its kebab-case literal — 'in-use' carries the hyphen", () => {
            expect(PooledConnectionState.Idle).toBe("idle");
            expect(PooledConnectionState.InUse).toBe("in-use");
            expect(PooledConnectionState.Retiring).toBe("retiring");
            expect(PooledConnectionState.Dead).toBe("dead");
            expect(PooledConnectionState.Closed).toBe("closed");
        });

        test("the surface is locked at exactly five states — CREATING has no wrapper state deliberately", () => {
            // While a physical connection is still being opened there
            // is nothing to wrap: the pool counts pending creations
            // separately and a wrapper exists only once its socket
            // does. A sixth member here would reopen that decision.
            expect(Object.keys(PooledConnectionState).sort()).toEqual([
                "Closed",
                "Dead",
                "Idle",
                "InUse",
                "Retiring",
            ]);
        });
    });

    describe("derived-union runtime values", () => {
        test("the enum-style reference and the bare string literal narrow to the same union and compare equal", () => {
            const fromConst: PooledConnectionState = PooledConnectionState.InUse;
            const fromLiteral: PooledConnectionState = "in-use";

            expect(fromConst).toBe(fromLiteral);
        });
    });
});
