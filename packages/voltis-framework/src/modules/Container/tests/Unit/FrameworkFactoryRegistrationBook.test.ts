import { describe, expect, test } from "bun:test";
import { FrameworkFactoryRegistrationBook } from "@voltis/modules/Container/FrameworkFactoryRegistrationBook";
import { Lifetime } from "@voltis/modules/Container/Types/Lifetime";

class DatabaseConnection
{
    public identify(): string { return "DatabaseConnection"; }
}

class QueryBuilder
{
    public identify(): string { return "QueryBuilder"; }
}

class AnotherService
{
    public identify(): string { return "AnotherService"; }
}

const stubFactory = (): object => ({});

describe("FrameworkFactoryRegistrationBook", () => {
    describe("register", () => {
        test("registers an entry retrievable by typeName", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "DatabaseConnection", stubFactory, Lifetime.SINGLETON);

            const entry = book.findByTypeName("DatabaseConnection");
            expect(entry).toBeDefined();
            expect(entry?.typeName).toBe("DatabaseConnection");
            expect(entry?.lifetime).toBe(Lifetime.SINGLETON);
            expect(entry?.factory).toBe(stubFactory);
        });

        test("registers an entry retrievable by constructor", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "DatabaseConnection", stubFactory, Lifetime.SINGLETON);

            const entry = book.findByConstructor(DatabaseConnection);
            expect(entry).toBeDefined();
            expect(entry?.typeName).toBe("DatabaseConnection");
        });

        test("registers entries with all three lifetime values", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "SingletonService", stubFactory, Lifetime.SINGLETON);
            book.register(QueryBuilder, "TransientService", stubFactory, Lifetime.TRANSIENT);
            book.register(AnotherService, "ScopedService", stubFactory, Lifetime.REQUEST_SCOPED);

            expect(book.findByTypeName("SingletonService")?.lifetime).toBe(Lifetime.SINGLETON);
            expect(book.findByTypeName("TransientService")?.lifetime).toBe(Lifetime.TRANSIENT);
            expect(book.findByTypeName("ScopedService")?.lifetime).toBe(Lifetime.REQUEST_SCOPED);
        });

        test("throws when the same typeName is registered twice (different constructors)", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "SharedTypeName", stubFactory, Lifetime.SINGLETON);

            expect(() =>
            {
                book.register(QueryBuilder, "SharedTypeName", stubFactory, Lifetime.TRANSIENT);
            }).toThrow(/already has an entry registered under the type name 'SharedTypeName'/);
        });

        test("throws when the same constructor is registered twice (different typeNames)", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "FirstName", stubFactory, Lifetime.SINGLETON);

            expect(() =>
            {
                book.register(DatabaseConnection, "SecondName", stubFactory, Lifetime.TRANSIENT);
            }).toThrow(/already registered as a framework factory service under type name 'FirstName'/);
        });

        test("throws with correct message mentioning the attempted typeName and the existing typeName", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "ExistingTypeName", stubFactory, Lifetime.SINGLETON);

            expect(() =>
            {
                book.register(DatabaseConnection, "AttemptedTypeName", stubFactory, Lifetime.TRANSIENT);
            }).toThrow(/'AttemptedTypeName'/);
        });
    });

    describe("findByTypeName", () => {
        test("returns undefined for an unregistered typeName", () => {
            const book = new FrameworkFactoryRegistrationBook();

            expect(book.findByTypeName("Unknown")).toBeUndefined();
        });

        test("returns the correct entry after registration", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "DatabaseConnection", stubFactory, Lifetime.REQUEST_SCOPED);

            const entry = book.findByTypeName("DatabaseConnection");
            expect(entry?.lifetime).toBe(Lifetime.REQUEST_SCOPED);
        });
    });

    describe("hasTypeName", () => {
        test("returns false before registration and true after", () => {
            const book = new FrameworkFactoryRegistrationBook();

            expect(book.hasTypeName("DatabaseConnection")).toBe(false);

            book.register(DatabaseConnection, "DatabaseConnection", stubFactory, Lifetime.SINGLETON);

            expect(book.hasTypeName("DatabaseConnection")).toBe(true);
        });

        test("returns false for a different typeName that was not registered", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "DatabaseConnection", stubFactory, Lifetime.SINGLETON);

            expect(book.hasTypeName("SomethingElse")).toBe(false);
        });
    });

    describe("findByConstructor", () => {
        test("returns undefined for an unregistered constructor", () => {
            const book = new FrameworkFactoryRegistrationBook();

            expect(book.findByConstructor(DatabaseConnection)).toBeUndefined();
        });

        test("returns the correct entry for a registered constructor", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "DatabaseConnection", stubFactory, Lifetime.TRANSIENT);

            const entry = book.findByConstructor(DatabaseConnection);
            expect(entry?.typeName).toBe("DatabaseConnection");
            expect(entry?.lifetime).toBe(Lifetime.TRANSIENT);
        });

        test("returns undefined for a constructor registered under a different typeName (no cross-contamination)", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "DatabaseConnection", stubFactory, Lifetime.SINGLETON);

            expect(book.findByConstructor(QueryBuilder)).toBeUndefined();
        });
    });

    describe("hasConstructor", () => {
        test("returns false before registration and true after", () => {
            const book = new FrameworkFactoryRegistrationBook();

            expect(book.hasConstructor(DatabaseConnection)).toBe(false);

            book.register(DatabaseConnection, "DatabaseConnection", stubFactory, Lifetime.SINGLETON);

            expect(book.hasConstructor(DatabaseConnection)).toBe(true);
        });

        test("returns false for a different constructor that was not registered", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "DatabaseConnection", stubFactory, Lifetime.SINGLETON);

            expect(book.hasConstructor(QueryBuilder)).toBe(false);
        });
    });

    describe("findTypeNameByConstructor", () => {
        test("returns undefined for an unregistered constructor", () => {
            const book = new FrameworkFactoryRegistrationBook();

            expect(book.findTypeNameByConstructor(DatabaseConnection)).toBeUndefined();
        });

        test("returns the correct typeName for a registered constructor", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "DatabaseConnection", stubFactory, Lifetime.SINGLETON);

            expect(book.findTypeNameByConstructor(DatabaseConnection)).toBe("DatabaseConnection");
        });

        test("returns the typeName even when it differs from the constructor name", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "CustomTypeName", stubFactory, Lifetime.SINGLETON);

            expect(book.findTypeNameByConstructor(DatabaseConnection)).toBe("CustomTypeName");
        });
    });

    describe("consistency guarantee — typeName and constructor lookups stay in sync", () => {
        test("findByTypeName and findByConstructor return the same entry object", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "DatabaseConnection", stubFactory, Lifetime.SINGLETON);

            const byTypeName = book.findByTypeName("DatabaseConnection");
            const byConstructor = book.findByConstructor(DatabaseConnection);

            expect(byTypeName).toBe(byConstructor);
        });

        test("multiple services do not cross-contaminate each other's lookups", () => {
            const book = new FrameworkFactoryRegistrationBook();

            book.register(DatabaseConnection, "DatabaseConnection", stubFactory, Lifetime.SINGLETON);
            book.register(QueryBuilder, "QueryBuilder", stubFactory, Lifetime.TRANSIENT);

            expect(book.findByTypeName("DatabaseConnection")?.typeName).toBe("DatabaseConnection");
            expect(book.findByTypeName("QueryBuilder")?.typeName).toBe("QueryBuilder");

            expect(book.findByConstructor(DatabaseConnection)?.typeName).toBe("DatabaseConnection");
            expect(book.findByConstructor(QueryBuilder)?.typeName).toBe("QueryBuilder");

            expect(book.findTypeNameByConstructor(DatabaseConnection)).toBe("DatabaseConnection");
            expect(book.findTypeNameByConstructor(QueryBuilder)).toBe("QueryBuilder");
        });
    });
});
