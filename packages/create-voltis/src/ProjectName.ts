import type { Reading } from "./Types/Reading";

/**
 * The name of a new project: the folder it is made in, the app's name
 * (`APP_NAME`), and, in lower case, its package's name.
 *
 * A name starts with a letter or a digit and holds only the letters a to
 * z, in either case, digits, `-`, `_` and `.`. That keeps out `.` and
 * `..`, a path, a name that reads as an option, and any character a shell,
 * a `.env` file or a string in TypeScript would need escaped, so the name
 * is written into the starter's files as it is. It is at most 214
 * characters long, npm's limit for a package's name.
 */
export class ProjectName
{
    public static readonly RULE: string =
        "A project's name starts with a letter or a digit, and holds only the letters a to z, digits, '-', '_' and '.'.";

    public static readonly MAXIMUM_LENGTH: number = 214;

    private static readonly ALLOWED_PATTERN: RegExp = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

    /** The name as it was given, which names the folder and the app. */
    public readonly value: string;

    private constructor(value: string)
    {
        this.value = value;
    }

    public static read(givenName: string): Reading<ProjectName>
    {
        if (givenName.length > ProjectName.MAXIMUM_LENGTH)
        {
            return {
                outcome: "refused",
                reason: `A project's name is at most ${ProjectName.MAXIMUM_LENGTH} characters long, and this one is ${givenName.length}.`,
            };
        }

        if (ProjectName.ALLOWED_PATTERN.test(givenName) === false)
        {
            return { outcome: "refused", reason: `'${givenName}' cannot be a project's name. ${ProjectName.RULE}` };
        }

        return { outcome: "accepted", value: new ProjectName(givenName) };
    }

    /** The name of the app's package, which npm requires in lower case. */
    public get packageName(): string
    {
        return this.value.toLowerCase();
    }
}
