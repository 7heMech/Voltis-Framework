import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { SessionValueError } from "#voltis/modules/Session/Errors/SessionValueError";
import { SessionFrameworkKeys } from "#voltis/modules/Session/Internal/SessionFrameworkKeys";
import { SessionState } from "#voltis/modules/Session/Internal/SessionState";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { installCapturingLogger, recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { PlainDataValue } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/**
 * `SessionState` is one request's view of a session's values: what was
 * loaded, what the request changed and removed, and the bookkeeping that
 * makes flash data last exactly one more request. Its tracked changes are
 * what the request's one save writes, so these cases pin them as well as
 * what reads back.
 */

type StoredValues = Readonly<Record<string, PlainDataValue>>;

/** A request that loaded `stored`, or no session when it is `null`. */
function stateOf(stored: StoredValues | null = {}): SessionState
{
    return new SessionState(stored, () => undefined);
}

/** What the next request loads: the values this one leaves, once it ends and its flash data ages. */
function nextRequestAfter(state: SessionState): SessionState
{
    state.ageFlashedValues();

    return stateOf(JSON.parse(JSON.stringify(state.encodedValues())) as StoredValues);
}

describe("SessionState — values", () =>
{
    test("a request with no session reads as empty, and holds nothing to store", () =>
    {
        const state = stateOf(null);

        expect(state.has("cart.items")).toBe(false);
        expect(state.read("cart.items")).toBeUndefined();
        expect(state.holdsValues).toBe(false);
        expect(state.hasChanges).toBe(false);
    });

    test("a written value reads back at once, decoded, and is tracked as changed", () =>
    {
        const state = stateOf();

        state.write("cart.items", [{ sku: "A" }]);

        expect(state.read("cart.items")).toEqual([{ sku: "A" }]);
        expect(state.changedValues()).toEqual({ "cart.items": [{ sku: "A" }] });
        expect(state.hasChanges).toBe(true);
    });

    test("a value read twice is decoded once: both reads hand back the same frozen value until it is written again", () =>
    {
        const state = stateOf({ "cart.items": [1, 2] });
        const first = state.read("cart.items");

        expect(state.read("cart.items")).toBe(first);

        state.write("cart.items", [3]);

        expect(state.read("cart.items")).not.toBe(first);
    });

    test("a value that is not plain data is refused at the write, and leaves the stored value and the changes as they were", () =>
    {
        const state = stateOf({ "cart.coupon": "SPRING" });
        const refusal = FailureCapture.thrown(() => state.write("cart.coupon", { at: new Date(0) }), SessionValueError);

        expect(refusal.path).toBe("cart.coupon.at");
        expect(state.read("cart.coupon")).toBe("SPRING");
        expect(state.hasChanges).toBe(false);
    });

    test("a removal is tracked, and a write after it is a change rather than a removal", () =>
    {
        const state = stateOf({ "cart.coupon": "SPRING", "cart.items": [] });

        state.remove("cart.coupon");

        expect(state.has("cart.coupon")).toBe(false);
        expect(state.removedKeyNames()).toEqual(["cart.coupon"]);

        state.write("cart.coupon", "SUMMER");

        expect(state.removedKeyNames()).toEqual([]);
        expect(state.changedValues()).toEqual({ "cart.coupon": "SUMMER" });
    });

    test("removing a key the session does not hold changes nothing", () =>
    {
        const state = stateOf({});

        state.remove("cart.coupon");

        expect(state.hasChanges).toBe(false);
    });

    test("clear() removes every value, the framework's own included, as invalidating a session does", () =>
    {
        const state = stateOf({ "cart.coupon": "SPRING", [SessionFrameworkKeys.CSRF_TOKEN]: "token" });

        state.clear();

        expect(state.holdsValues).toBe(false);
        expect(state.removedKeyNames().toSorted()).toEqual([SessionFrameworkKeys.CSRF_TOKEN, "cart.coupon"].toSorted());
    });

    test("applicationKeys() leaves out the framework's own keys", () =>
    {
        const state = stateOf({ "cart.coupon": "SPRING", [SessionFrameworkKeys.CSRF_TOKEN]: "token", [SessionFrameworkKeys.FLASHED_NOW]: [] });

        expect(state.applicationKeys()).toEqual(["cart.coupon"]);
    });

    test("clearTrackedChanges() empties what a save would write and keeps the values", () =>
    {
        const state = stateOf();

        state.write("cart.coupon", "SPRING");
        state.clearTrackedChanges();

        expect(state.hasChanges).toBe(false);
        expect(state.read("cart.coupon")).toBe("SPRING");
    });
});

describe("SessionState — first use", () =>
{
    test("onFirstUse runs once, at the first noted use, and building the state is not a use", () =>
    {
        let firstUses = 0;
        const state = new SessionState({}, () =>
        {
            firstUses += 1;
        });

        expect(state.wasUsed).toBe(false);

        state.noteUse();
        state.noteUse();

        expect(firstUses).toBe(1);
        expect(state.wasUsed).toBe(true);
    });
});

describe("SessionState — reloading under the lock", () =>
{
    test("fresher values replace the loaded ones, with this request's own changes and removals kept on top", () =>
    {
        const state = stateOf({ "cart.items": [1], "cart.coupon": "SPRING", "cart.note": "old" });

        state.write("cart.items", [1, 2]);
        state.remove("cart.note");
        state.reload({ "cart.items": [9], "cart.coupon": "SUMMER", "cart.note": "fresh", "cart.added": true });

        expect(state.read("cart.items")).toEqual([1, 2]);
        expect(state.read("cart.coupon")).toBe("SUMMER");
        expect(state.has("cart.note")).toBe(false);
        expect(state.read("cart.added")).toBe(true);
        expect(state.changedValues()).toEqual({ "cart.items": [1, 2] });
        expect(state.removedKeyNames()).toEqual(["cart.note"]);
    });

    test("a value read before the reload is read again from the fresher values", () =>
    {
        const state = stateOf({ "cart.coupon": "SPRING" });

        expect(state.read("cart.coupon")).toBe("SPRING");

        state.reload({ "cart.coupon": "SUMMER" });

        expect(state.read("cart.coupon")).toBe("SUMMER");
    });
});

describe("SessionState — flash data across requests", () =>
{
    test("a flashed value is readable on its own request and the next, and gone on the one after", () =>
    {
        const flashing = stateOf();

        flashing.flash("notice.status", "Saved");

        expect(flashing.read("notice.status")).toBe("Saved");

        const next = nextRequestAfter(flashing);

        expect(next.read("notice.status")).toBe("Saved");

        const afterThat = nextRequestAfter(next);

        expect(afterThat.has("notice.status")).toBe(false);
        expect(afterThat.has(SessionFrameworkKeys.FLASHED_NOW)).toBe(false);
        expect(afterThat.has(SessionFrameworkKeys.FLASHED_BEFORE)).toBe(false);
    });

    test("reflash() keeps everything the request before flashed for one more request", () =>
    {
        const flashing = stateOf();

        flashing.flash("notice.status", "Saved");
        flashing.flash("notice.level", "info");

        const next = nextRequestAfter(flashing);

        next.reflash();

        const afterThat = nextRequestAfter(next);

        expect(afterThat.read("notice.status")).toBe("Saved");
        expect(afterThat.read("notice.level")).toBe("info");
        expect(nextRequestAfter(afterThat).has("notice.status")).toBe(false);
    });

    test("keep() keeps only the keys named, and ignores a key the request before did not flash", () =>
    {
        const flashing = stateOf({ "cart.coupon": "SPRING" });

        flashing.flash("notice.status", "Saved");
        flashing.flash("notice.level", "info");

        const next = nextRequestAfter(flashing);

        next.keep(["notice.status", "cart.coupon"]);

        const afterThat = nextRequestAfter(next);

        expect(afterThat.read("notice.status")).toBe("Saved");
        expect(afterThat.has("notice.level")).toBe(false);
        expect(afterThat.read("cart.coupon")).toBe("SPRING");
        expect(nextRequestAfter(afterThat).read("cart.coupon")).toBe("SPRING");
    });

    test("writing a flashed key makes it an ordinary value, which outlives the flash", () =>
    {
        const flashing = stateOf();

        flashing.flash("notice.status", "Saved");
        flashing.write("notice.status", "Pinned");

        expect(nextRequestAfter(nextRequestAfter(flashing)).read("notice.status")).toBe("Pinned");
    });

    test("removing a flashed key takes it out of the flash bookkeeping too", () =>
    {
        const flashing = stateOf();

        flashing.flash("notice.status", "Saved");
        flashing.remove("notice.status");

        expect(flashing.has(SessionFrameworkKeys.FLASHED_NOW)).toBe(false);
    });

    test("a flash list edited by hand to hold more than key names keeps only its names", () =>
    {
        const state = stateOf({ "notice.status": "Saved", [SessionFrameworkKeys.FLASHED_BEFORE]: ["notice.status", 5, null, { key: "x" }] });

        state.ageFlashedValues();

        expect(state.has("notice.status")).toBe(false);
    });

    test("a flash list stored as something other than a list reads as empty, and ageing removes nothing it should not", () =>
    {
        const state = stateOf({ "cart.coupon": "SPRING", [SessionFrameworkKeys.FLASHED_BEFORE]: "cart.coupon" });

        state.ageFlashedValues();

        expect(state.read("cart.coupon")).toBe("SPRING");
    });
});

describe("SessionState — stored values that cannot be read back", () =>
{
    let capture: ReturnType<typeof installCapturingLogger>;
    let transport: CapturingTransport;

    beforeEach(() =>
    {
        capture = installCapturingLogger();
        transport = capture.transport;
    });

    afterEach(() =>
    {
        capture.restore();
    });

    test("one reads as absent, and is logged once on Session with its key and reason, however often it is read", async () =>
    {
        const state = stateOf({ "profile.data": { $voltis: "money", value: "5" } });

        expect(state.read("profile.data")).toBeUndefined();
        expect(state.read("profile.data")).toBeUndefined();
        expect(state.has("profile.data")).toBe(true);

        const records = await recordsCapturedOnChannel(transport, "Session");

        expect(records).toHaveLength(1);
        expect(records[0]?.context).toEqual({ storedKey: "profile.data", reason: "unknown-tag" });
    });
});
