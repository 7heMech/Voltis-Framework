/**
 * One entry of a session schema, as `SessionSchema.value()` declares it:
 * a value of some type, stored under the entry's own name unless
 * `storedAs` names another.
 */
export class SessionValueDeclaration<ValueType>
{
    public static readonly displayName: string = "SessionValueDeclaration";

    public readonly kind = "value" as const;

    /** Carries the value's type. Nothing is stored in it. */
    protected declare readonly valueType?: ValueType;

    public constructor(public readonly storedAs: string | null) {}
}
