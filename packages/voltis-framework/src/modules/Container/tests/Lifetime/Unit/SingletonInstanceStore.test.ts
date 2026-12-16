import { describe, expect, test } from "bun:test";
import { SingletonInstanceStore } from "#voltis/modules/Container/Lifetime/SingletonInstanceStore";

describe("SingletonInstanceStore", () => {
    test("set then get returns the same reference", () => {
        const store = new SingletonInstanceStore();
        const instance = { marker: "instance" };

        store.set("AuthService", instance);

        expect(store.get("AuthService")).toBe(instance);
    });

    test("has is false before set and true after set", () => {
        const store = new SingletonInstanceStore();

        expect(store.has("AuthService")).toBe(false);
        store.set("AuthService", { marker: "instance" });
        expect(store.has("AuthService")).toBe(true);
    });

    test("get returns undefined for an unknown resolution key", () => {
        const store = new SingletonInstanceStore();

        expect(store.get("NotThere")).toBeUndefined();
    });

    test("setting the same key again replaces the stored instance", () => {
        const store = new SingletonInstanceStore();
        const firstInstance = { version: 1 };
        const secondInstance = { version: 2 };

        store.set("Service", firstInstance);
        store.set("Service", secondInstance);

        expect(store.get("Service")).toBe(secondInstance);
    });
});
