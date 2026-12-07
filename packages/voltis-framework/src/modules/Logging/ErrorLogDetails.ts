/** Which own properties of an error a declaration names: the only ones logged, or the ones left out. */
type ErrorLogDetailsRule = "only-named" | "all-but-named";

type ErrorLogDetailsDeclaration = {
    readonly rule: ErrorLogDetailsRule;
    readonly propertyNames: readonly string[];
};

/**
 * An error's log details: the own properties a log writes for it, beside
 * its name, message, stack frames and cause.
 *
 * Every own enumerable property is a log detail unless the error says
 * otherwise, so a system error's `code`, `errno` and `syscall`, or a field
 * an application's error class declares, reach the log. An error whose
 * properties can hold what must never be logged says so in one of two
 * ways:
 *
 * - `leaveOut()` names the properties a log never writes, for an error
 *   class of your own whose one field holds a secret or personal data: the
 *   Mail module leaves out the addresses a mail server refused;
 * - `limitTo()` names the only properties a log writes, for an error whose
 *   fields you do not control: the Database module limits the Postgres
 *   driver's error, which it keeps as a `cause`, to its codes, since its
 *   `detail` field repeats the values of the row a statement was refused
 *   for.
 *
 * The declaration is a hidden property on the error itself, keyed through
 * `Symbol.for`, so it travels with the error wherever it is thrown or
 * kept, and a framework bundle and a workspace copy read the same one. The
 * latest call on an error replaces an earlier one.
 */
export class ErrorLogDetails
{
    public static readonly displayName: string = "ErrorLogDetails";

    private static readonly DECLARATION: unique symbol = Symbol.for("voltis.framework.ErrorLogDetails.declaration");

    /**
     * Names the error's own properties a log never writes. Returns the
     * error, so a class can call it from its constructor or a caller as it
     * throws.
     */
    public static leaveOut<ErrorType extends Error>(error: ErrorType, propertyNames: readonly string[]): ErrorType
    {
        return ErrorLogDetails.declare(error, "all-but-named", propertyNames);
    }

    /**
     * Names the only own properties of the error a log writes, of those it
     * has; an empty list leaves only its name, message, stack frames and
     * cause. Returns the error.
     */
    public static limitTo<ErrorType extends Error>(error: ErrorType, propertyNames: readonly string[]): ErrorType
    {
        return ErrorLogDetails.declare(error, "only-named", propertyNames);
    }

    /** Whether a log writes the error's own property of this key, by the error's declaration, if it has one. */
    public static isLogged(error: Error, propertyKey: string | symbol): boolean
    {
        const declaration: unknown = Reflect.get(error, ErrorLogDetails.DECLARATION);

        if (ErrorLogDetails.isDeclaration(declaration) === false)
        {
            return true;
        }

        const isNamed = typeof propertyKey === "string" && declaration.propertyNames.includes(propertyKey);

        return declaration.rule === "only-named" ? isNamed : isNamed === false;
    }

    private static declare<ErrorType extends Error>(
        error: ErrorType,
        rule: ErrorLogDetailsRule,
        propertyNames: readonly string[]
    ): ErrorType
    {
        const declaration: ErrorLogDetailsDeclaration = Object.freeze({
            rule: rule,
            propertyNames: Object.freeze([...propertyNames]),
        });

        Object.defineProperty(error, ErrorLogDetails.DECLARATION, {
            value: declaration,
            enumerable: false,
            writable: false,
            configurable: true,
        });

        return error;
    }

    private static isDeclaration(value: unknown): value is ErrorLogDetailsDeclaration
    {
        if (typeof value !== "object" || value === null)
        {
            return false;
        }

        const rule: unknown = Reflect.get(value, "rule");
        const propertyNames: unknown = Reflect.get(value, "propertyNames");

        return (rule === "only-named" || rule === "all-but-named") && Array.isArray(propertyNames);
    }
}
