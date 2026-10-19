import { RepositoryDefinitionError } from "@voltis/modules/Database/Errors/RepositoryDefinitionError";
import type { CountableVersion } from "@voltis/modules/Database/Orm/Types/CountableVersion";
import type { ManagedColumns } from "@voltis/modules/Database/Orm/Types/ManagedColumns";

/**
 * How a repository counts a version column, and the one judge of what
 * a version is. A version is an integer inside the range of an `int8`,
 * the widest integer a version column can be, held as a number while
 * that number and the next one are exact, as a bigint, or as the
 * decimal digits an `int8` arrives as. The commit planner moves a
 * loaded version on with it, and `expectVersion()` checks the version a
 * caller saw with it, before comparing the two as integers.
 */
export class VersionCounter
{
    public static readonly displayName: string = "VersionCounter";

    private static readonly INT8_MINIMUM: bigint = -(2n ** 63n);
    private static readonly INT8_MAXIMUM: bigint = 2n ** 63n - 1n;

    /** An integer's decimal digits, no more than an `int8` can have, with an optional minus sign. */
    private static readonly INTEGER_DIGITS: RegExp = /^-?\d{1,19}$/;

    /**
     * Whether `value` is a version: a number that is a safe integer and
     * stays one when moved on, so its count is exact; or a bigint, or a
     * string of decimal digits, inside the `int8` range.
     */
    public static isVersion(value: unknown): value is CountableVersion
    {
        if (typeof value === "number")
        {
            return Number.isSafeInteger(value) && Number.isSafeInteger(value + 1);
        }

        if (typeof value === "bigint")
        {
            return VersionCounter.isInInt8Range(value);
        }

        if (typeof value === "string")
        {
            return VersionCounter.INTEGER_DIGITS.test(value) && VersionCounter.isInInt8Range(BigInt(value));
        }

        return false;
    }

    /**
     * The version a version column holds for an object, refused with
     * `RepositoryDefinitionError` when it holds anything else: the table
     * in the database does not match its declaration. `subject` names the
     * object, as `PersistedSubject.describe()` does.
     */
    public static requireVersion(value: unknown, version: NonNullable<ManagedColumns["version"]>, subject: string): CountableVersion
    {
        if (VersionCounter.isVersion(value))
        {
            return value;
        }

        throw new RepositoryDefinitionError(
            version.repositoryName,
            `its table's versionColumn '${version.columnPropertyName}' holds no integer for ${subject}: the table in ` +
            `the database does not match its declaration. Make the column a NOT NULL integer.`
        );
    }

    /** One more than `version`, in the form it was read in. */
    public static nextAfter(version: CountableVersion): CountableVersion
    {
        if (typeof version === "number")
        {
            return version + 1;
        }

        if (typeof version === "bigint")
        {
            return version + 1n;
        }

        return String(BigInt(version) + 1n);
    }

    /**
     * `version` written as its decimal digits, the one way an integer's
     * are written: a number, a bigint and the digits of one integer,
     * leading zeros included, give the same string.
     */
    public static digitsOf(version: CountableVersion): string
    {
        return BigInt(version).toString();
    }

    /**
     * What kind of value `value` is, for a refusal that says why it is
     * not a version without echoing it.
     */
    public static describeKind(value: unknown): string
    {
        switch (typeof value)
        {
            case "number":
                return Number.isSafeInteger(value)
                    ? "the largest safe integer, whose next version would not be exact"
                    : "a number that is not a safe integer";
            case "bigint":
                return "a bigint outside the range of an int8";
            case "string":
                return "a string that is not the decimal digits of an integer in the range of an int8";
            case "undefined":
                return "undefined";
            case "boolean":
                return "a boolean";
            case "symbol":
                return "a symbol";
            case "function":
                return "a function";
            case "object":
                return value === null ? "null" : "an object";
        }
    }

    private static isInInt8Range(value: bigint): boolean
    {
        return value >= VersionCounter.INT8_MINIMUM && value <= VersionCounter.INT8_MAXIMUM;
    }
}
