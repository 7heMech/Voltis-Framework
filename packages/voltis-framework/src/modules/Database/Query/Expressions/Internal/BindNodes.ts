import { DatabaseValueDomain } from "#voltis/modules/Database/Sql/DatabaseValueDomain";
import { QueryBuildError } from "#voltis/modules/Database/Errors/QueryBuildError";
import type { BindNode } from "#voltis/modules/Database/Query/Ast/ExpressionNode";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";

/**
 * The bind boundary for the positions the comparison funnel does not
 * pass through — a `case` branch, an array element, an alternative in
 * `coalesce()` and its siblings, a whole JSON document. The
 * declaration lens types every one of them by the cell type, so the
 * widening to `DatabaseValue` lives here; but a JavaScript caller, a
 * cast, or a typo'd variable reaches them all the same, and an
 * `undefined` would go to the wire as NULL while a class instance
 * would go as a JSON document — silently, in both cases. Every
 * builder here therefore consults `DatabaseValueDomain`, the judge
 * `Expression.comparandNode` already consults, so a value is refused
 * in ONE wording wherever it binds, with `subject` naming the
 * position that refused it.
 */
export class BindNodes
{
    /** A value bound as it is, under no cast — what an untyped position takes. */
    public static plain(value: unknown, subject: string): BindNode
    {
        return { kind: "bind", value: BindNodes.requireValue(value, subject), castTo: null };
    }

    /**
     * A whole JSON document or fragment: encoded as JSON TEXT and cast
     * to the document's own type. Encoded HERE, once, because the
     * driver sends a string as it is and a JavaScript array as a
     * Postgres array literal — neither of which is JSON — so an
     * unencoded document compares against the wrong value (an empty
     * array arrives as the empty OBJECT) or fails the cast outright.
     */
    public static jsonDocument(value: unknown, typeName: "json" | "jsonb", subject: string): BindNode
    {
        return {
            kind: "bind",
            value: JSON.stringify(BindNodes.requireValue(value, subject)),
            castTo: { kind: "sql_type", typeName, schemaName: null, isUserDefined: false, isArray: false },
        };
    }

    /**
     * A list of documents as ONE `jsonb[]` bind, each element encoded
     * so a string element parses as a JSON string. Its elements come
     * through the membership funnel, which has judged them already.
     */
    public static jsonDocumentList(values: readonly DatabaseValue[]): BindNode
    {
        return {
            kind: "bind",
            value: values.map((element) => JSON.stringify(element)),
            castTo: { kind: "sql_type", typeName: "jsonb", schemaName: null, isUserDefined: false, isArray: true },
        };
    }

    private static requireValue(value: unknown, subject: string): DatabaseValue
    {
        if (DatabaseValueDomain.isValue(value) === false)
        {
            throw new QueryBuildError(
                `${subject} is ${DatabaseValueDomain.describe(value)}, not a database value — ${DatabaseValueDomain.remedy(value)}`
            );
        }

        return value;
    }
}
