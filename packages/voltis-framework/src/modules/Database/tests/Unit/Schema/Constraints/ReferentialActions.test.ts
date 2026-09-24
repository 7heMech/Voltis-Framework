import { describe, expect, test } from "bun:test";

import { ConstraintDeferrability } from "@voltis/modules/Database/Types/ConstraintDeferrability";
import { ForeignKeyAction } from "@voltis/modules/Database/Types/ForeignKeyAction";
import { ReferentialActions } from "@voltis/modules/Database/Schema/Constraints/ReferentialActions";
import { SchemaDefinitionError } from "@voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ReferenceOptions } from "@voltis/modules/Database/Schema/Types/ReferenceOptions";

/**
 * `ReferentialActions` is the one place a `references()` call's
 * options are read — the column modifier and the table-level
 * `foreignKey(...).references(...)` both go through it. The two
 * vocabulary refusals are pinned here once, at their own site; the
 * callers pin only that they wire through. An omitted option records
 * `null` (the server's `NO ACTION`, or not deferrable), so a reader
 * can tell the server default apart from a stated one.
 */

const ACTION_VOCABULARY = "references() takes onDelete and onUpdate of 'cascade', 'restrict', 'set null', 'set default' or 'no action'";
const DEFERRABILITY_VOCABULARY = "references() takes deferrable of 'initially immediate' or 'initially deferred'";

function captureSchemaDefinitionError(work: () => unknown): SchemaDefinitionError
{
    try
    {
        work();
    }
    catch (thrown)
    {
        expect(thrown).toBeInstanceOf(SchemaDefinitionError);

        return thrown as SchemaDefinitionError;
    }

    throw new Error("expected the resolution to throw SchemaDefinitionError, but it returned");
}

/**
 * The options type admits only the vocabulary; a value forced past it
 * is what the runtime guard exists for, so the adversarial cases
 * build the record untyped and cast once, here.
 */
function resolveUntyped(options: Record<string, unknown>): ReturnType<typeof ReferentialActions.resolve>
{
    return ReferentialActions.resolve(options as ReferenceOptions);
}

describe("ReferentialActions", () => {
    describe("an omitted option records null — the server default, told apart from a stated one", () => {
        test("resolve({}) records null for all three", () => {
            expect(ReferentialActions.resolve({})).toEqual({ onDelete: null, onUpdate: null, deferrable: null });
        });

        test("an explicit undefined is an omission, not a value", () => {
            expect(resolveUntyped({ onDelete: undefined, onUpdate: undefined, deferrable: undefined })).toEqual({
                onDelete: null,
                onUpdate: null,
                deferrable: null,
            });
        });

        test("a stated 'no action' is recorded as the string, not collapsed into the null that means the same to the server", () => {
            expect(ReferentialActions.resolve({ onDelete: "no action" })).toEqual({ onDelete: "no action", onUpdate: null, deferrable: null });
        });

        test("a record with no prototype resolves like an empty one", () => {
            expect(resolveUntyped(Object.create(null) as Record<string, unknown>)).toEqual({ onDelete: null, onUpdate: null, deferrable: null });
        });

        test("an own '__proto__' key carries nothing — only the three named options are read", () => {
            const smuggled = JSON.parse("{\"__proto__\": {\"onDelete\": \"cascade\"}}") as Record<string, unknown>;

            expect(Object.hasOwn(smuggled, "__proto__")).toBe(true);
            expect(resolveUntyped(smuggled)).toEqual({ onDelete: null, onUpdate: null, deferrable: null });
        });

        test("keys outside the three options are ignored, not refused", () => {
            expect(resolveUntyped({ onDelete: "cascade", onCommit: "cascade" })).toEqual({ onDelete: "cascade", onUpdate: null, deferrable: null });
        });
    });

    describe("every member of the vocabularies is accepted, on either action", () => {
        test.each(Object.values(ForeignKeyAction))("onDelete %p is recorded verbatim", (action) => {
            expect(ReferentialActions.resolve({ onDelete: action })).toEqual({ onDelete: action, onUpdate: null, deferrable: null });
        });

        test.each(Object.values(ForeignKeyAction))("onUpdate %p is recorded verbatim", (action) => {
            expect(ReferentialActions.resolve({ onUpdate: action })).toEqual({ onDelete: null, onUpdate: action, deferrable: null });
        });

        test.each(Object.values(ConstraintDeferrability))("deferrable %p is recorded verbatim", (deferrability) => {
            expect(ReferentialActions.resolve({ deferrable: deferrability })).toEqual({ onDelete: null, onUpdate: null, deferrable: deferrability });
        });

        test("all three together record independently", () => {
            expect(ReferentialActions.resolve({
                onDelete: ForeignKeyAction.Cascade,
                onUpdate: ForeignKeyAction.SetNull,
                deferrable: ConstraintDeferrability.InitiallyDeferred,
            })).toEqual({ onDelete: "cascade", onUpdate: "set null", deferrable: "initially deferred" });
        });
    });

    describe("an action outside the vocabulary is refused, naming the vocabulary and echoing the value", () => {
        test("onDelete 'bogus' → the action vocabulary, received 'bogus'", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ onDelete: "bogus" }));

            expect(error.message).toContain(`${ACTION_VOCABULARY} — received 'bogus'`);
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("onUpdate 'bogus' is refused through the same guard", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ onUpdate: "bogus" }));

            expect(error.message).toContain(`${ACTION_VOCABULARY} — received 'bogus'`);
        });

        test("the vocabulary is case-sensitive — 'CASCADE' is not 'cascade'", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ onDelete: "CASCADE" }));

            expect(error.message).toContain("received 'CASCADE'");
        });

        test("null is refused — only undefined means omitted", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ onDelete: null }));

            expect(error.message).toContain(`${ACTION_VOCABULARY} — received 'null'`);
        });

        test("null on onUpdate is refused the same way", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ onUpdate: null }));

            expect(error.message).toContain(`${ACTION_VOCABULARY} — received 'null'`);
        });

        test("the empty string is refused, echoed as ''", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ onDelete: "" }));

            expect(error.message).toContain("received ''");
        });

        test("a member followed by a NUL is a different string and is refused", () => {
            const withNul = "cascade\x00";

            expect(withNul.charCodeAt(7)).toBe(0);

            const error = captureSchemaDefinitionError(() => resolveUntyped({ onDelete: withNul }));

            expect(error.message).toContain(ACTION_VOCABULARY);
            expect(error.message).toContain(`received '${withNul}'`);
        });

        test.each([
            [42, "42"],
            [true, "true"],
            [{}, "[object Object]"],
        ])("a non-string %p is refused, echoed through String() as %p", (value, echoed) => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ onDelete: value }));

            expect(error.message).toContain(`${ACTION_VOCABULARY} — received '${echoed}'`);
        });

        test("onDelete is checked before onUpdate — a bad pair reports onDelete's value", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ onDelete: "first", onUpdate: "second" }));

            expect(error.message).toContain("received 'first'");
        });
    });

    describe("a deferrability outside the vocabulary is refused through its own guard", () => {
        test("'deferred' alone is not a member → the deferrability vocabulary, received 'deferred'", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ deferrable: "deferred" }));

            expect(error.message).toContain(`${DEFERRABILITY_VOCABULARY} — received 'deferred'`);
            expect(error.message).not.toContain("onDelete");
            expect(error.tableName).toBeNull();
            expect(error.columnName).toBeNull();
        });

        test("a foreign key action is not a deferrability — the two vocabularies do not overlap", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ deferrable: "cascade" }));

            expect(error.message).toContain(`${DEFERRABILITY_VOCABULARY} — received 'cascade'`);
        });

        test("null is refused — only undefined means not deferrable", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ deferrable: null }));

            expect(error.message).toContain(`${DEFERRABILITY_VOCABULARY} — received 'null'`);
        });

        test("a number is refused, echoed through String()", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ deferrable: 1 }));

            expect(error.message).toContain(`${DEFERRABILITY_VOCABULARY} — received '1'`);
        });

        test("the actions are checked before the deferrability — a bad action beside a bad deferrability reports the action", () => {
            const error = captureSchemaDefinitionError(() => resolveUntyped({ onUpdate: "bogus", deferrable: "deferred" }));

            expect(error.message).toContain(ACTION_VOCABULARY);
            expect(error.message).not.toContain("initially immediate");
        });
    });
});
