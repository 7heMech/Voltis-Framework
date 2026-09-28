import { describe, expect, test } from "bun:test";

import { ColumnOwnership } from "@voltis/modules/Database/Schema/ColumnOwnership";
import { QueryBuilderFactory } from "@voltis/modules/Database/Query/Builders/QueryBuilderFactory";
import { alias } from "@voltis/modules/Database/Schema/Helpers/alias";
import { buildQueryBuilderDependencies } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestServices";
import { index } from "@voltis/modules/Database/Schema/Helpers/index";
import { serial } from "@voltis/modules/Database/Schema/Helpers/serial";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { valuesSource } from "@voltis/modules/Database/Schema/Helpers/valuesSource";

/**
 * A column names its table only by alias, while the database
 * validation rules take a bare column (`.unique(users.email)`) and need
 * the table reference behind it — its definition, its connection
 * setting, its primary key. The lookup answers with the very reference
 * that built the column, and with `null` for a column no declaration
 * built.
 */

const builders = new QueryBuilderFactory(buildQueryBuilderDependencies());

const teams = table("teams", {
    id: serial().primaryKey(),
    name: text(),
    slug: text(),
});

describe("ColumnOwnership", () => {
    test("every column table() declares is owned by that very reference", () => {
        for (const column of [teams.id, teams.name, teams.slug])
        {
            expect(ColumnOwnership.ownerOf(column)).toBe(teams as never);
        }
    });

    test("the reference's other routes to a column hand out the same owned objects", () => {
        expect(ColumnOwnership.ownerOf(teams.$column("name"))).toBe(teams as never);
        expect(ColumnOwnership.ownerOf(teams.$primaryKey[0]!)).toBe(teams as never);

        for (const column of [...teams.$columns, ...teams.$except(teams.slug).$columns])
        {
            expect(ColumnOwnership.ownerOf(column)).toBe(teams as never);
        }
    });

    test("an alias() is a reference of its own: its columns are owned by the alias, the base's by the base", () => {
        const parentTeams = alias(teams, "parent_teams");

        expect(parentTeams.name).not.toBe(teams.name);
        expect(ColumnOwnership.ownerOf(parentTeams.name)).toBe(parentTeams as never);
        expect(ColumnOwnership.ownerOf(teams.name)).toBe(teams as never);
    });

    test("a table with constraint callbacks owns its own columns, never the provisional reference the callbacks received", () => {
        let provisionalName: unknown = null;

        const indexedTeams = table("indexed_teams", { id: serial().primaryKey(), name: text() }, {
            indexes: function(provisional) {
                provisionalName = provisional.name;

                return [index(provisional.name)];
            },
        });

        expect(provisionalName).not.toBe(indexedTeams.name);
        expect(ColumnOwnership.ownerOf(indexedTeams.name)).toBe(indexedTeams as never);
    });

    test("a named query's and a values source's columns have no owner — no declaration built them", () => {
        const recent = builders.from(teams).select(teams.name).as("recent");
        const incoming = valuesSource("incoming", { name: text() }, [{ name: "core" }]);

        expect(ColumnOwnership.ownerOf(recent.name)).toBeNull();
        expect(ColumnOwnership.ownerOf(incoming.name)).toBeNull();
    });

    test("an object that is not a declared column has no owner — an expression over one included", () => {
        expect(ColumnOwnership.ownerOf(teams.name.lower())).toBeNull();
        expect(ColumnOwnership.ownerOf({ $table: "teams", $column: "name" })).toBeNull();
        expect(ColumnOwnership.ownerOf(teams)).toBeNull();
    });
});
