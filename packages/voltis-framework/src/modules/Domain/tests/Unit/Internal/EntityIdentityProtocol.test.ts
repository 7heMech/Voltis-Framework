import { describe, expect, test } from "bun:test";

import { Entity, Identity } from "#voltis/modules/Domain/main";
import { EntityIdentityProtocol } from "#voltis/modules/Domain/Internal/EntityIdentityProtocol";
import type { EntityKey } from "#voltis/modules/Domain/Types/EntityKey";
import type { IdentityAssignment } from "#voltis/modules/Domain/Types/IdentityAssignment";

/**
 * How the framework reads an entity's identity, assigns the id the
 * database generated for its insert, and returns it to pending when
 * that insert is undone: three methods under `Symbol.for` keys, so an
 * entity from another bundle copy of the framework is recognised by
 * its methods rather than its class, and nothing parsed from data can
 * pose as one.
 */

class Shipment extends Entity<number>
{
    private constructor(identity: Identity<number>)
    {
        super(identity);
    }

    public static withIdentity(identity: Identity<number>): Shipment
    {
        return new Shipment(identity);
    }
}

/** An entity as another bundle copy's `Entity` looks here: the three methods, and no class in common. */
function foreignCarrier(): Record<symbol, unknown>
{
    let assignment: IdentityAssignment<EntityKey> = { state: "pending" };

    return {
        [EntityIdentityProtocol.ASSIGN]: function(id: EntityKey): void
        {
            assignment = { state: "assigned", id: id };
        },
        [EntityIdentityProtocol.CLEAR]: function(): void
        {
            assignment = { state: "pending" };
        },
        [EntityIdentityProtocol.READ]: function(): IdentityAssignment<EntityKey>
        {
            return assignment;
        },
    };
}

/** A foreign carrier without the method under `missingKey`. */
function carrierWithout(missingKey: symbol): Record<symbol, unknown>
{
    const carrier = foreignCarrier();

    Reflect.deleteProperty(carrier, missingKey);

    return carrier;
}

describe("the protocol's keys", () => {
    test("each is a Symbol.for key, so every bundle copy of the framework reads the same one", () => {
        const protocolKeys: readonly symbol[] = [EntityIdentityProtocol.ASSIGN, EntityIdentityProtocol.CLEAR, EntityIdentityProtocol.READ];

        expect(protocolKeys).toEqual([
            Symbol.for("voltis.framework.EntityIdentityProtocol.assign"),
            Symbol.for("voltis.framework.EntityIdentityProtocol.clear"),
            Symbol.for("voltis.framework.EntityIdentityProtocol.read"),
        ]);
        expect(new Set(protocolKeys).size).toBe(3);
    });
});

describe("EntityIdentityProtocol.isCarriedBy()", () => {
    test("an entity carries the protocol", () => {
        expect(EntityIdentityProtocol.isCarriedBy(Shipment.withIdentity(Identity.pending()))).toBe(true);
    });

    test("an object with the three methods carries it, as an entity from another bundle copy does", () => {
        expect(EntityIdentityProtocol.isCarriedBy(foreignCarrier())).toBe(true);
    });

    test.each([
        ["assign", EntityIdentityProtocol.ASSIGN],
        ["clear", EntityIdentityProtocol.CLEAR],
        ["read", EntityIdentityProtocol.READ],
    ])("an object missing the %s method does not carry it, though it has the other two", (_methodName, missingKey) => {
        expect(EntityIdentityProtocol.isCarriedBy(carrierWithout(missingKey))).toBe(false);
    });

    test("a key holding something other than a method does not carry it", () => {
        const carrier = foreignCarrier();

        carrier[EntityIdentityProtocol.READ] = { state: "pending" };

        expect(EntityIdentityProtocol.isCarriedBy(carrier)).toBe(false);
    });

    test("the same methods under the keys' names as strings do not carry it, so nothing parsed from data can pose as an entity", () => {
        const carrier = foreignCarrier();
        const stringKeyed = {
            "voltis.framework.EntityIdentityProtocol.assign": carrier[EntityIdentityProtocol.ASSIGN],
            "voltis.framework.EntityIdentityProtocol.clear": carrier[EntityIdentityProtocol.CLEAR],
            "voltis.framework.EntityIdentityProtocol.read": carrier[EntityIdentityProtocol.READ],
        };

        expect(EntityIdentityProtocol.isCarriedBy(stringKeyed)).toBe(false);
    });

    test.each([
        ["null", null],
        ["undefined", undefined],
        ["a number", 7],
        ["a string", "shipment"],
    ])("%s does not carry it", (_description, value) => {
        expect(EntityIdentityProtocol.isCarriedBy(value)).toBe(false);
    });
});

describe("assigning, clearing and reading an identity", () => {
    test("assign moves a pending identity to assigned, and getId() answers with the id", () => {
        const shipment = Shipment.withIdentity(Identity.pending());

        EntityIdentityProtocol.assign(shipment, 41);

        expect(EntityIdentityProtocol.read(shipment)).toEqual({ state: "assigned", id: 41 });
        expect(shipment.getId()).toBe(41);
    });

    test("clear returns the identity to pending, so getId() refuses again, as when an insert is undone", () => {
        const shipment = Shipment.withIdentity(Identity.pending());

        EntityIdentityProtocol.assign(shipment, 41);
        EntityIdentityProtocol.clear(shipment);

        expect(EntityIdentityProtocol.read(shipment)).toEqual({ state: "pending" });
        expect(shipment.hasId()).toBe(false);
        expect(() => shipment.getId()).toThrow("Shipment's id is not assigned yet");
    });

    test("read reports a pending identity where getId() would throw", () => {
        expect(EntityIdentityProtocol.read(Shipment.withIdentity(Identity.pending()))).toEqual({ state: "pending" });
    });

    test("an assignment gives the entity a new identity, leaving the one it was created with pending", () => {
        const identity = Identity.pending<number>();
        const shipment = Shipment.withIdentity(identity);

        EntityIdentityProtocol.assign(shipment, 41);

        expect(identity.isAssigned()).toBe(false);
        expect(shipment.getId()).toBe(41);
    });

    test("the protocol calls the carrier's own methods, so an entity from another bundle copy is assigned and cleared too", () => {
        const carrier = foreignCarrier();

        if (EntityIdentityProtocol.isCarriedBy(carrier) === false)
        {
            throw new Error("the foreign carrier should carry the protocol");
        }

        EntityIdentityProtocol.assign(carrier, "shipment-9");
        expect(EntityIdentityProtocol.read(carrier)).toEqual({ state: "assigned", id: "shipment-9" });

        EntityIdentityProtocol.clear(carrier);
        expect(EntityIdentityProtocol.read(carrier)).toEqual({ state: "pending" });
    });
});
