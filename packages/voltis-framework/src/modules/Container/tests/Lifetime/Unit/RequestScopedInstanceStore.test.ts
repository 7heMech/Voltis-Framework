import { describe, expect, test } from "bun:test";
import { RequestScopedInstanceStore } from "@voltis/modules/Container/Lifetime/RequestScopedInstanceStore";

describe("RequestScopedInstanceStore", () => {
    describe("basic usage before dispose", () => {
        test("set then get returns the same reference", () => {
            const store = new RequestScopedInstanceStore();
            const instance = { marker: "scoped" };

            store.set("PerRequestService", instance);

            expect(store.get("PerRequestService")).toBe(instance);
        });

        test("has is false before set and true after set", () => {
            const store = new RequestScopedInstanceStore();

            expect(store.has("PerRequestService")).toBe(false);
            store.set("PerRequestService", { marker: "scoped" });
            expect(store.has("PerRequestService")).toBe(true);
        });

        test("get returns undefined for an unknown resolution key", () => {
            const store = new RequestScopedInstanceStore();

            expect(store.get("Missing")).toBeUndefined();
        });
    });

    describe("dispose semantics", () => {
        test("dispose clears stored entries so a fresh store behaviour cannot leak", () => {
            const store = new RequestScopedInstanceStore();
            store.set("Temporary", { marker: "scoped" });

            store.dispose();

            expect(() => store.has("Temporary")).toThrow(
                "Cannot use a request-scoped instance store after it has been disposed."
            );
        });

        test("get on a disposed store throws with a clear message", () => {
            const store = new RequestScopedInstanceStore();
            store.dispose();

            expect(() => store.get("Anything")).toThrow(
                "Cannot use a request-scoped instance store after it has been disposed."
            );
        });

        test("set on a disposed store throws with a clear message", () => {
            const store = new RequestScopedInstanceStore();
            store.dispose();

            expect(() => store.set("NewService", {})).toThrow(
                "Cannot use a request-scoped instance store after it has been disposed."
            );
        });

        test("double dispose is safe and does not throw on the second call", () => {
            const store = new RequestScopedInstanceStore();

            expect(() => {
                store.dispose();
                store.dispose();
            }).not.toThrow();
        });
    });

    describe("isDisposed", () => {
        test("reports false on a fresh store and true after dispose", () => {
            const store = new RequestScopedInstanceStore();

            expect(store.isDisposed).toBe(false);
            store.dispose();
            expect(store.isDisposed).toBe(true);
        });

        test("reads safely on a disposed store — the one accessor that must not throw", () => {
            // The request-scope layer reads this getter to distinguish an
            // ended scope from a missing one; if it threw like get/has/set,
            // that distinction (and its tailored error) would be unreachable.
            const store = new RequestScopedInstanceStore();
            store.dispose();
            store.dispose();

            expect(store.isDisposed).toBe(true);
        });
    });
});
