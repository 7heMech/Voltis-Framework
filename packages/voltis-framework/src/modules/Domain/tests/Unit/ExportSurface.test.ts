import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "bun:test";

import * as domainBarrel from "#voltis/modules/Domain/main";
import { AggregateRoot } from "#voltis/modules/Domain/AggregateRoot";
import { DomainEvent } from "#voltis/modules/Domain/DomainEvent";
import { Entity } from "#voltis/modules/Domain/Entity";
import { DomainModelError } from "#voltis/modules/Domain/Errors/DomainModelError";
import { EntityIdentityNotAssignedError } from "#voltis/modules/Domain/Errors/EntityIdentityNotAssignedError";
import { InvalidEntityKeyError } from "#voltis/modules/Domain/Errors/InvalidEntityKeyError";
import { Identity } from "#voltis/modules/Domain/Identity";
import { ValueObject } from "#voltis/modules/Domain/ValueObject";
import type { EntityKey, InvalidEntityKeyReason } from "#voltis/modules/Domain/main";

describe("voltis/domain export surface", () => {
    test("the runtime surface is exactly the deliberate public API — additions and leaks both fail here", () => {
        // Type-only exports carry no runtime key; this pins every VALUE
        // the barrel ships. A new export is a public-API decision and
        // must be made here deliberately.
        expect(Object.keys(domainBarrel).sort()).toEqual([
            "AggregateRoot",
            "DomainEvent",
            "DomainEventNotReleasedError",
            "DomainModelError",
            "Entity",
            "EntityIdentityNotAssignedError",
            "Identity",
            "InvalidEntityKeyError",
            "ValueObject",
        ]);
    });

    test("the barrel re-exports the same classes the framework uses internally — one identity, one prototype chain", () => {
        expect(domainBarrel.Entity).toBe(Entity);
        expect(domainBarrel.AggregateRoot).toBe(AggregateRoot);
        expect(domainBarrel.ValueObject).toBe(ValueObject);
        expect(domainBarrel.DomainEvent).toBe(DomainEvent);
        expect(domainBarrel.Identity).toBe(Identity);
        expect(domainBarrel.DomainModelError).toBe(DomainModelError);
        expect(domainBarrel.EntityIdentityNotAssignedError).toBe(EntityIdentityNotAssignedError);
        expect(domainBarrel.InvalidEntityKeyError).toBe(InvalidEntityKeyError);

        // A userland `catch (e) { e instanceof DomainModelError }` must
        // match the errors the bases throw: identity, not parallel copies.
        expect(new domainBarrel.InvalidEntityKeyError("unsafe-integer")).toBeInstanceOf(domainBarrel.DomainModelError);
        expect(new domainBarrel.EntityIdentityNotAssignedError("Order")).toBeInstanceOf(domainBarrel.DomainModelError);
    });

    test("the key type and the refusal reason are nameable from the barrel, and stay type-only", () => {
        // Compile-time half (held by `bun run typecheck`): the type-only
        // imports above resolve from the barrel, and the annotations
        // match what they name.
        const keys: readonly EntityKey[] = ["a1f0c3", 42];
        const reasons: readonly InvalidEntityKeyReason[] = ["unsafe-integer", "lone-surrogate"];

        expect([keys.length, reasons.length]).toEqual([2, 2]);

        // Runtime half: a type export carries no runtime key.
        for (const typeName of ["EntityKey", "InvalidEntityKeyReason"])
        {
            expect(typeName in domainBarrel).toBe(false);
        }
    });

    test("internals stay internal — the identity protocol, the equality judge and the carrier types never leak", () => {
        // The protocol and the carrier are the Database module's bridge
        // into an entity's id; the judge is the value objects' and the
        // unit of work's. None is userland vocabulary.
        for (const internalName of ["EntityIdentityProtocol", "StructuralEquality", "EntityIdentityCarrier", "IdentityAssignment"])
        {
            expect(internalName in domainBarrel).toBe(false);
        }
    });

    test("package.json maps './domain' to the module barrel, so userland 'voltis/domain' imports resolve", () => {
        // Drift guard over the real package definition: the barrel alone
        // is unreachable from userland unless the export entry exists.
        const packageJsonPath = fileURLToPath(new URL("../../../../../package.json", import.meta.url));
        const packageDefinition = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
            readonly exports: Record<string, string>;
        };

        expect(packageDefinition.exports["./domain"]).toBe("./src/modules/Domain/main.ts");
    });
});
