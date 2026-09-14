/**
 * Structural equality over plain AST nodes — what `distinct on` and a
 * set operation's `order by` need to match an expression against the
 * select list. Plain objects and arrays compare member by member,
 * primitives by `Object.is`; anything else (a bound datetime primitive,
 * a byte array, a fragment) compares by identity, which is exact for
 * the column and operator nodes those clauses are built from.
 */
export class NodeEquality
{
    public static equal(left: unknown, right: unknown): boolean
    {
        if (Object.is(left, right))
        {
            return true;
        }

        if (Array.isArray(left) && Array.isArray(right))
        {
            return left.length === right.length && left.every((element, index) => NodeEquality.equal(element, right[index]));
        }

        if (NodeEquality.isPlainObject(left) && NodeEquality.isPlainObject(right))
        {
            const leftKeys = Object.keys(left);
            const rightKeys = Object.keys(right);

            return leftKeys.length === rightKeys.length
                && leftKeys.every((key) => Object.hasOwn(right, key) && NodeEquality.equal(left[key], right[key]));
        }

        return false;
    }

    private static isPlainObject(value: unknown): value is Record<string, unknown>
    {
        if (typeof value !== "object" || value === null)
        {
            return false;
        }

        const prototype: unknown = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null;
    }
}
