import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { DomainEventNotReleasedError } from "#voltis/modules/Domain/Errors/DomainEventNotReleasedError";
import { DomainModelError } from "#voltis/modules/Domain/Errors/DomainModelError";
import { EntityIdentityNotAssignedError } from "#voltis/modules/Domain/Errors/EntityIdentityNotAssignedError";
import { InvalidEntityKeyError } from "#voltis/modules/Domain/Errors/InvalidEntityKeyError";
import type { InvalidEntityKeyReason } from "#voltis/modules/Domain/Types/InvalidEntityKeyReason";

/**
 * The Domain module's mechanism errors, as one family: each concrete
 * class carries the minification-safe name pair and a stable code,
 * keeps a cause, and is caught by one mapping on `DomainModelError`.
 * A row per class; the completeness check at the bottom fails when a
 * class lands in Errors/ without one.
 */

type ErrorCatalogueEntry = {
    readonly className: string;
    readonly errorClass: { readonly displayName: string };
    readonly expectedCode: string;
    readonly construct: (options?: { cause?: unknown }) => DomainModelError;
};

const ERROR_CATALOGUE: readonly ErrorCatalogueEntry[] = [
    {
        className: "EntityIdentityNotAssignedError",
        errorClass: EntityIdentityNotAssignedError,
        expectedCode: "domain-entity-identity-not-assigned",
        construct: (options) => new EntityIdentityNotAssignedError("Customer", options),
    },
    {
        className: "InvalidEntityKeyError",
        errorClass: InvalidEntityKeyError,
        expectedCode: "domain-invalid-entity-key",
        construct: (options) => new InvalidEntityKeyError("unsafe-integer", options),
    },
    {
        className: "DomainEventNotReleasedError",
        errorClass: DomainEventNotReleasedError,
        expectedCode: "domain-event-not-released",
        construct: (options) => new DomainEventNotReleasedError("OrderPlaced", options),
    },
];

const catalogueRows = ERROR_CATALOGUE.map((entry) => [entry.className, entry] as const);

/** Every message `InvalidEntityKeyError` writes, one per reason. */
const INVALID_ENTITY_KEY_MESSAGES: readonly (readonly [InvalidEntityKeyReason, string])[] = [
    [
        "unsafe-integer",
        "Identity.of() was given a numeric id that is not a safe integer. A numeric id must be a whole number "
        + "between -(2^53 - 1) and 2^53 - 1; use a string id for anything else.",
    ],
    [
        "lone-surrogate",
        "Identity.of() was given a string id holding a lone surrogate, half of a UTF-16 pair, which has no UTF-8 "
        + "form, so no database column can store the id as written. Check the id with isWellFormed(), or replace "
        + "such characters deliberately with toWellFormed().",
    ],
];

describe("Domain module errors", () => {
    describe("the family base, DomainModelError", () => {
        test.each(catalogueRows)("%s is a DomainModelError, so one mapping catches the family", (_, entry) => {
            expect(entry.construct()).toBeInstanceOf(DomainModelError);
        });

        test.each(catalogueRows)("%s is a real Error", (_, entry) => {
            expect(entry.construct()).toBeInstanceOf(Error);
        });

        test("the base carries the minification-safe displayName", () => {
            expect(DomainModelError.displayName).toBe("DomainModelError");
        });
    });

    describe("the displayName and name pair", () => {
        // The reporter labels a log record with `name`, and `displayName`
        // survives a minified build; both match the class name.
        test.each(catalogueRows)("%s carries both", (_, entry) => {
            expect(Object.hasOwn(entry.errorClass, "displayName")).toBe(true);
            expect(entry.errorClass.displayName).toBe(entry.className);
            expect(entry.construct().name).toBe(entry.className);
        });
    });

    describe("machine-readable codes", () => {
        test.each(catalogueRows)("%s advertises its exact code", (_, entry) => {
            expect(entry.construct().code).toBe(entry.expectedCode);
        });

        test("codes are unique across the family, so a log or an alert rule can match on one", () => {
            const codes = ERROR_CATALOGUE.map((entry) => entry.expectedCode);

            expect(new Set(codes).size).toBe(codes.length);
        });
    });

    describe("cause chaining", () => {
        test.each(catalogueRows)("%s keeps a cause given through its options", (_, entry) => {
            const cause = new Error("the failure underneath");

            expect(entry.construct({ cause: cause }).cause).toBe(cause);
        });

        test.each(catalogueRows)("%s has no cause when none is given", (_, entry) => {
            expect(Object.hasOwn(entry.construct(), "cause")).toBe(false);
        });
    });

    describe("catalogue completeness", () => {
        test("the table covers every concrete error class in Errors/, read from the source tree, both ways", () => {
            const errorsDirectoryPath = fileURLToPath(new URL("../../../Errors", import.meta.url));

            const classNamesInDirectory = readdirSync(errorsDirectoryPath)
                .filter((fileName) => fileName.endsWith(".ts"))
                .map((fileName) => fileName.slice(0, -".ts".length))
                .filter((className) => className !== "DomainModelError")
                .toSorted();

            expect(ERROR_CATALOGUE.map((entry) => entry.className).toSorted()).toEqual(classNamesInDirectory);
        });
    });

    describe("EntityIdentityNotAssignedError", () => {
        test("names the entity as a field and in its message, with the fix", () => {
            const error = new EntityIdentityNotAssignedError("Customer");

            expect(error.entityName).toBe("Customer");
            expect(error.message).toBe(
                "Customer's id is not assigned yet: it was created with Identity.pending(), so the database "
                + "assigns the id when the entity is first committed. Commit before reading the id, inside "
                + "transactional() if it is needed mid-operation."
            );
        });
    });

    describe("InvalidEntityKeyError", () => {
        test.each(INVALID_ENTITY_KEY_MESSAGES)("the %s reason is a field, and its message names the kind of id, never the id", (reason, expectedMessage) => {
            const error = new InvalidEntityKeyError(reason);

            expect(error.reason).toBe(reason);
            expect(error.message).toBe(expectedMessage);
        });

        test("each reason has a message of its own", () => {
            const messages = INVALID_ENTITY_KEY_MESSAGES.map(([reason]) => new InvalidEntityKeyError(reason).message);

            expect(new Set(messages).size).toBe(INVALID_ENTITY_KEY_MESSAGES.length);
        });
    });
});
