import { afterEach, describe, expect, test } from "bun:test";

import { FieldReference, isFieldReference } from "@voltis/modules/Validation/Refs/FieldReference";
import { v } from "@voltis/modules/Validation/Helpers/v";

/**
 * The `voltisFieldReference` brand discriminator must read OWN
 * properties only — never traverse the prototype chain.
 *
 * If `Object.prototype.voltisFieldReference` is ever polluted with
 * `true` (a buggy deep-merge in a dependency, a
 * `target[userControlledKey] = value` sink in app code, etc.), a
 * prototype-traversing read on `value.voltisFieldReference` would
 * cause every plain object to look like a `FieldReference`. Downstream,
 * `resolveRefOrValue` would read `path` (which doesn't exist on the
 * polluted prototype, so resolves to `undefined`) and pass it to
 * `walkPath`, which calls `path.split(".")` — `undefined.split` is a
 * `TypeError`, crashing every validation request that goes through a
 * comparison rule.
 *
 * `Object.hasOwn` in the discriminator removes the entire crash
 * class without changing the legitimate `v.ref(...)` path.
 *
 * These tests deliberately pollute `Object.prototype` then restore
 * it in `afterEach`, so the rest of the suite is untouched.
 */
describe("isFieldReference — prototype-pollution safety", () => {
    const POLLUTION_KEY = "voltisFieldReference";

    afterEach(function restoreObjectPrototype()
    {
        // Always delete — Object.prototype must not carry the brand
        // across test boundaries even if a test forgot to set it.
        delete (Object.prototype as Record<string, unknown>)[POLLUTION_KEY];
    });

    test("a real FieldReference still passes the brand check after the fix", async () => {
        // Sanity floor: the legitimate v.ref(...) path is unaffected.
        // If the fix accidentally rejected real references, every
        // comparison rule using v.ref(...) would silently degrade.
        const reference = new FieldReference<string>("password");

        expect(isFieldReference(reference)).toBe(true);
    });

    test("a plain object is rejected even when Object.prototype is polluted with voltisFieldReference: true", async () => {
        // Pollute the prototype: the exact poisoning the prototype-
        // pollution attack vector relies on.
        (Object.prototype as Record<string, unknown>)[POLLUTION_KEY] = true;

        // A bare object satisfies the polluted prototype lookup
        // (pre-fix it would have returned true), but has no OWN
        // `voltisFieldReference` — Object.hasOwn returns false, the
        // brand check fails, and the validator continues treating
        // this as a literal comparand.
        const plainObject = {};

        expect(isFieldReference(plainObject)).toBe(false);
    });

    test("a real FieldReference still passes when Object.prototype is polluted", async () => {
        // The fix must not over-correct: a genuine reference has its
        // own `voltisFieldReference` from the class constructor, so
        // Object.hasOwn returns true and the brand check passes
        // independently of whatever the prototype carries.
        (Object.prototype as Record<string, unknown>)[POLLUTION_KEY] = true;

        const reference = new FieldReference<number>("amount");

        expect(isFieldReference(reference)).toBe(true);
    });

    test("comparison rules using v.ref(...) survive prototype pollution end-to-end", async () => {
        // End-to-end pin: even with a polluted prototype, a schema
        // using v.ref(...) for a cross-field comparison still
        // validates correctly. Pre-fix, the comparison rule's
        // `resolveRefOrValue(literalValue)` would walk into the
        // crashing path (the literal — a plain object — was
        // misidentified as a FieldReference, and `undefined.split`
        // fired). Post-fix, literals are correctly identified and
        // the comparison runs.
        (Object.prototype as Record<string, unknown>)[POLLUTION_KEY] = true;

        const schema = v.schema({
            password:        v.string().required(),
            passwordConfirm: v.string().required().equalTo(v.ref("password")),
        });

        const ok = await schema.validateWithoutThrow({
            password:        "correct-horse-battery-staple",
            passwordConfirm: "correct-horse-battery-staple",
        });

        expect(ok.success).toBe(true);

        const fail = await schema.validateWithoutThrow({
            password:        "one",
            passwordConfirm: "other",
        });

        expect(fail.success).toBe(false);
    });

    test("an own `voltisFieldReference: true` on a plain object is still accepted (duck-typing contract preserved)", async () => {
        // The brand is intentional duck-typing — a plain object with
        // an OWN `voltisFieldReference: true` is treated as a
        // reference. This is by design (and astronomically unlikely
        // in practice given the `voltis`-prefixed name), and the fix
        // does NOT change that contract. Pinned so a future "make
        // it strictly require an `instanceof FieldReference`"
        // refactor surfaces as a deliberate change rather than a
        // silent breakage of dual-instantiation scenarios (the same
        // reason the framework prefers brands over `instanceof` for
        // some discriminators).
        const lookalike: { voltisFieldReference: true; path: string } = {
            voltisFieldReference: true,
            path: "amount",
        };

        expect(isFieldReference(lookalike)).toBe(true);
    });
});
