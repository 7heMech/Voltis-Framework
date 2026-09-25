import { describe, expect, test } from "bun:test";

import { check } from "@voltis/modules/Database/Schema/Helpers/check";
import { foreignKey } from "@voltis/modules/Database/Schema/Helpers/foreignKey";
import { idPrimaryKey } from "@voltis/modules/Database/Schema/Helpers/idPrimaryKey";
import { index } from "@voltis/modules/Database/Schema/Helpers/index";
import { integer } from "@voltis/modules/Database/Schema/Helpers/integer";
import { table } from "@voltis/modules/Database/Schema/Helpers/table";
import { memberships, teams, users } from "@voltis/modules/Testing/Internal/Database/QueryBuilderTestSchema";
import { text } from "@voltis/modules/Database/Schema/Helpers/text";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import { unique } from "@voltis/modules/Database/Schema/Helpers/unique";
import type { CheckConstraintDefinition } from "@voltis/modules/Database/Schema/Constraints/CheckConstraintDefinition";
import type { ForeignKeyDefinition } from "@voltis/modules/Database/Schema/Constraints/ForeignKeyDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";
import type { IndexDefinition } from "@voltis/modules/Database/Schema/Constraints/IndexDefinition";
import type { Table } from "@voltis/modules/Database/Schema/Types/Table";
import type { TableOptions } from "@voltis/modules/Database/Schema/Types/TableOptions";
import type { UniqueConstraintDefinition } from "@voltis/modules/Database/Schema/Constraints/UniqueConstraintDefinition";

/**
 * The table-level constraint callbacks as the compiler sees them:
 * each receives the table's OWN typed reference — the same lens a
 * query reads columns through — and returns the declaration class of
 * its kind. The compiler holds the shapes; ownership (a callback may
 * only use its own table's columns) is a runtime rule, and the last
 * block says so in code.
 *
 * The teeth are in `bun run typecheck`: the runtime test at the bottom
 * only proves the file loaded.
 */

type Equal<Left, Right> =
    (<Probe>() => Probe extends Left ? 1 : 2) extends (<Probe>() => Probe extends Right ? 1 : 2) ? true : false;
type Expect<Condition extends true> = Condition;

/** The columns every table under test declares; a value so the callbacks below run over one shape. */
const constrainedColumns = {
    id: idPrimaryKey(),
    email: text(),
    teamId: integer("team_id"),
    userId: integer(),
    createdAt: timestamptz(),
};

type ConstrainedOptions = TableOptions<"constrained", typeof constrainedColumns>;

/** The parameter every callback receives, read off the option's own signature. */
type CallbackTable = Parameters<NonNullable<ConstrainedOptions["indexes"]>>[0];

// --- the callback parameter is the table itself ---

type _CallbackReceivesTheTable = [
    Expect<Equal<CallbackTable, Table<"constrained", typeof constrainedColumns>>>,

    // The alias carries the literal; a column is a reference of THIS
    // table under its property name, over its declared state.
    Expect<Equal<CallbackTable["$alias"], "constrained">>,
    Expect<Equal<CallbackTable["email"]["$table"], "constrained">>,
    Expect<Equal<CallbackTable["email"]["$column"], "email">>,
    Expect<Equal<CallbackTable["email"]["$state"], Fresh<string>>>,
    Expect<Equal<CallbackTable["email"]["$family"], "text">>,

    // The four callbacks share one parameter type.
    Expect<Equal<Parameters<NonNullable<ConstrainedOptions["uniques"]>>[0], CallbackTable>>,
    Expect<Equal<Parameters<NonNullable<ConstrainedOptions["checks"]>>[0], CallbackTable>>,
    Expect<Equal<Parameters<NonNullable<ConstrainedOptions["foreignKeys"]>>[0], CallbackTable>>,
];

// --- each callback returns the declaration class of its kind ---

type _CallbackReturnsItsClass = [
    Expect<Equal<ReturnType<NonNullable<ConstrainedOptions["indexes"]>>, readonly IndexDefinition[]>>,
    Expect<Equal<ReturnType<NonNullable<ConstrainedOptions["uniques"]>>, readonly UniqueConstraintDefinition[]>>,
    Expect<Equal<ReturnType<NonNullable<ConstrainedOptions["checks"]>>, readonly CheckConstraintDefinition[]>>,
    Expect<Equal<ReturnType<NonNullable<ConstrainedOptions["foreignKeys"]>>, readonly ForeignKeyDefinition[]>>,
];

// --- the shapes a caller SHOULD be able to write ---

/** Never called: every callback shape the compiler accepts, over the table's own columns. */
function callbackPositives(): void
{
    table("constrained", constrainedColumns, {
        // A plain column, an ordered column and an expression are all
        // index items.
        indexes: (constrained) => [
            index(constrained.email),
            index(constrained.createdAt.desc()),
            index(constrained.email.lower()).unique().where(constrained.teamId.gt(0)).include(constrained.id),
        ],
        uniques: (constrained) => [unique(constrained.teamId, constrained.email).nullsNotDistinct()],
        checks: (constrained) => [check("constrained_team_positive", constrained.teamId.gt(0))],
        foreignKeys: (constrained) => [
            foreignKey(constrained.teamId).references(() => [teams.id], { onDelete: "cascade" }),
            foreignKey(constrained.userId, constrained.teamId)
                .references(() => [memberships.userId, memberships.teamId], { onUpdate: "restrict", deferrable: "initially deferred" })
                .name("constrained_membership_fkey"),
        ],
    });

    // The column-level form takes the same vocabulary.
    integer().references(() => teams.id, { deferrable: "initially deferred" });
    integer().references(() => users.id, { onDelete: "set null", onUpdate: "no action" });
}

/**
 * Never called: ownership is a RUNTIME rule. A column of another table
 * compiles inside this table's callback — the resolver refuses it when
 * `table()` runs, naming the foreign alias — so the compiler holds
 * only the shape.
 */
function ownershipIsRuntimeOnly(): void
{
    table("constrained", constrainedColumns, {
        indexes: () => [index(users.email)],
        uniques: () => [unique(teams.name)],
    });
}

// --- negatives ---

/** Never called: declared so the compiler checks each directive below is still an error. */
function callbackParameterNegatives(): void
{
    table("constrained", constrainedColumns, {
        indexes: (constrained) => {
            // @ts-expect-error — a column the table does not declare.
            void constrained.nope;

            return [index(constrained.email)];
        },
    });
}

/** Never called: each callback refuses the other kinds' declarations. */
function callbackReturnNegatives(): void
{
    table("constrained", constrainedColumns, {
        // @ts-expect-error — the indexes callback returns index() declarations, not unique() ones.
        indexes: (constrained) => [unique(constrained.email)],
    });

    table("constrained", constrainedColumns, {
        // @ts-expect-error — the uniques callback returns unique() declarations, not index() ones.
        uniques: (constrained) => [index(constrained.email)],
    });

    table("constrained", constrainedColumns, {
        // @ts-expect-error — the checks callback returns check() declarations, not unique() ones.
        checks: (constrained) => [unique(constrained.email)],
    });

    table("constrained", constrainedColumns, {
        // @ts-expect-error — the foreignKeys callback returns foreignKey(...).references(...) declarations, not index() ones.
        foreignKeys: (constrained) => [index(constrained.teamId)],
    });

    table("constrained", constrainedColumns, {
        // @ts-expect-error — a bare foreignKey(...) is the columns step, not a foreign key: the type-level twin of "has no references()".
        foreignKeys: (constrained) => [foreignKey(constrained.teamId)],
    });
}

/** Never called: the helpers take plain columns where they say so. */
function helperArgumentNegatives(): void
{
    table("constrained", constrainedColumns, {
        // @ts-expect-error — unique() takes plain columns; an expression carries no column identity.
        uniques: (constrained) => [unique(constrained.email.lower())],
    });

    table("constrained", constrainedColumns, {
        // @ts-expect-error — index() takes columns, expressions and ordered columns; a string is none of these.
        indexes: () => [index("email")],
    });

    table("constrained", constrainedColumns, {
        foreignKeys: (constrained) => [
            // @ts-expect-error — the referential actions are a closed vocabulary.
            foreignKey(constrained.teamId).references(() => [teams.id], { onDelete: "bogus" }),
        ],
    });

    table("constrained", constrainedColumns, {
        foreignKeys: (constrained) => [
            // @ts-expect-error — a foreign key's target thunk returns a LIST of columns, so a bare column is refused.
            foreignKey(constrained.teamId).references(() => teams.id),
        ],
    });
}

/** Never called: the declaration options beside the callbacks are typed too. */
function declarationOptionNegatives(): void
{
    // @ts-expect-error — a composite key names declared properties only.
    table("constrained", constrainedColumns, { primaryKey: ["nope"] });

    // @ts-expect-error — a table comment is text.
    table("constrained", constrainedColumns, { comment: 5 });
}

describe("the table constraint callbacks", () => {
    test("every compile-time pin above is enforced by the type checker, not by this runtime pass", () => {
        // Bun erases types, so this case only proves the module loaded
        // and consumes each matrix so `noUnusedLocals` keeps them
        // honest. `bun run typecheck` is what enforces the pins.
        const callbackReceivesTheTable: _CallbackReceivesTheTable = [true, true, true, true, true, true, true, true, true];
        const callbackReturnsItsClass: _CallbackReturnsItsClass = [true, true, true, true];

        expect([callbackReceivesTheTable, callbackReturnsItsClass].flat()).not.toContain(false);
        expect(typeof callbackPositives).toBe("function");
        expect(typeof ownershipIsRuntimeOnly).toBe("function");
        expect(typeof callbackParameterNegatives).toBe("function");
        expect(typeof callbackReturnNegatives).toBe("function");
        expect(typeof helperArgumentNegatives).toBe("function");
        expect(typeof declarationOptionNegatives).toBe("function");
    });
});
