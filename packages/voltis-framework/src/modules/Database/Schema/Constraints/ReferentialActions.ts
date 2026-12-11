import { ConstraintDeferrability } from "#voltis/modules/Database/Types/ConstraintDeferrability";
import { ForeignKeyAction } from "#voltis/modules/Database/Types/ForeignKeyAction";
import { SchemaDefinitionError } from "#voltis/modules/Database/Errors/SchemaDefinitionError";
import type { ReferenceOptions } from "#voltis/modules/Database/Schema/Types/ReferenceOptions";
import type { ReferentialActionFacts } from "#voltis/modules/Database/Schema/Types/ReferentialActionFacts";

/**
 * The one place a `references()` call's options are read — the
 * column modifier and the table-level `foreignKey(...).references(...)`
 * both declare the same actions and deferrability. An omitted option
 * records `null`: the server's `NO ACTION`, or not deferrable. A value
 * forced past the types is refused.
 */
export class ReferentialActions
{
    private static readonly FOREIGN_KEY_ACTIONS: ReadonlySet<string> = new Set(Object.values(ForeignKeyAction));
    private static readonly CONSTRAINT_DEFERRABILITIES: ReadonlySet<string> = new Set(Object.values(ConstraintDeferrability));

    public static resolve(options: ReferenceOptions): ReferentialActionFacts
    {
        return {
            onDelete: ReferentialActions.requireForeignKeyAction(options.onDelete),
            onUpdate: ReferentialActions.requireForeignKeyAction(options.onUpdate),
            deferrable: ReferentialActions.requireConstraintDeferrability(options.deferrable),
        };
    }

    private static requireForeignKeyAction(action: ForeignKeyAction | undefined): ForeignKeyAction | null
    {
        if (action === undefined)
        {
            return null;
        }

        if (ReferentialActions.FOREIGN_KEY_ACTIONS.has(action) === false)
        {
            throw new SchemaDefinitionError(
                `references() takes onDelete and onUpdate of 'cascade', 'restrict', 'set null', 'set default' or 'no action' — received '${String(action)}'`,
                { tableName: null, columnName: null }
            );
        }

        return action;
    }

    private static requireConstraintDeferrability(deferrability: ConstraintDeferrability | undefined): ConstraintDeferrability | null
    {
        if (deferrability === undefined)
        {
            return null;
        }

        if (ReferentialActions.CONSTRAINT_DEFERRABILITIES.has(deferrability) === false)
        {
            throw new SchemaDefinitionError(
                `references() takes deferrable of 'initially immediate' or 'initially deferred' — received '${String(deferrability)}'`,
                { tableName: null, columnName: null }
            );
        }

        return deferrability;
    }
}
