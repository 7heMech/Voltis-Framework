import { describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ScopeFailureReason, ScopeOutcome } from "#voltis/modules/Container/Types/ScopeOutcome";
import type { Equal, Expect } from "#voltis/modules/Testing/Internal/TypeScript/Types/TypeEquality";

/**
 * A store is disposed with how its scope ended, stated every time and
 * never implied: `dispose()` with no outcome, or with one that names no
 * real ending, is a compile error. The teeth are in `bun run typecheck`;
 * the runtime test at the bottom only proves the file loaded.
 */

type _OutcomePins = [
    Expect<Equal<ScopeFailureReason, "threw" | "producer-failed" | "disconnected" | "timed-out" | "shutdown" | "session-ended">>,
    Expect<Equal<ScopeOutcome, { readonly outcome: "completed" } | { readonly outcome: "failed"; readonly reason: ScopeFailureReason }>>,
    Expect<Equal<Parameters<RequestScopedInstanceStore["dispose"]>, [outcome: ScopeOutcome]>>,
];

function disposalsAtCompileTime(store: RequestScopedInstanceStore): void
{
    store.dispose({ outcome: "completed" });
    store.dispose({ outcome: "failed", reason: "shutdown" });

    // @ts-expect-error — an outcome is required: disposal never implies one
    store.dispose();
    // @ts-expect-error — a failure names its reason
    store.dispose({ outcome: "failed" });
    // @ts-expect-error — a reason must be one the framework records
    store.dispose({ outcome: "failed", reason: "cancelled" });
    // @ts-expect-error — a completed scope carries no reason
    store.dispose({ outcome: "completed", reason: "threw" });
    // @ts-expect-error — an outcome is the object, never its bare name
    store.dispose("completed");
}

describe("the outcome a store is disposed with", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        const pinned: _OutcomePins | null = null;

        // Bun erases types, so this case only proves the module loaded.
        expect([typeof disposalsAtCompileTime, pinned]).toEqual(["function", null]);
    });
});
