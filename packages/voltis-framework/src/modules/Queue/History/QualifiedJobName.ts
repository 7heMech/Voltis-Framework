import { FrameworkJobRegistry } from "@voltis/modules/Job/FrameworkJobRegistry";

/**
 * A job class as an operator names it on the command line: the module
 * that declares the class, a colon, and the class's name, as in
 * `Orders:SendOrderReceiptJob`. A row names its class by a longer key,
 * the class's file and then its name, and two modules can each declare a
 * class of one name, so the module is what tells them apart.
 *
 * - A class under `modules/<Module>/` is `<Module>:<ClassName>`.
 * - A class under `shared/` is `Shared:<ClassName>`.
 * - One of the framework's own jobs is `voltis:<ClassName>`.
 *
 * A queued listener's delivery is named the same way, by its listener
 * class. A key of any other form has no qualified name, so its jobs can
 * be named only by id.
 */
export class QualifiedJobName
{
    public static readonly displayName: string = "QualifiedJobName";

    /** The module part of a class declared under `shared/`. */
    public static readonly SHARED_MODULE: string = "Shared";

    /** The module part of one of the framework's own jobs. */
    public static readonly FRAMEWORK_MODULE: string = "voltis";

    private static readonly SEPARATOR: string = ":";

    /**
     * Two parts around one colon. Neither part holds whitespace, a control
     * character, or a character a class key gives a meaning of its own
     * (`:`, `/`, `\` and `#`).
     */
    private static readonly FORM: RegExp = /^[^\s\p{Cc}:/\\#]+:[^\s\p{Cc}:/\\#]+$/u;

    /** One part of {@link FORM}, on its own. */
    private static readonly PART: RegExp = /^[^\s\p{Cc}:/\\#]+$/u;

    /** Whether `text` has the form `<Module>:<ClassName>`. */
    public static isWellFormed(text: string): boolean
    {
        return QualifiedJobName.FORM.test(text);
    }

    /**
     * Whether `text` is a class name with no module before it: what an
     * operator who knows only the class types. It is one part of a name,
     * with no colon.
     */
    public static isClassNameAlone(text: string): boolean
    {
        return QualifiedJobName.PART.test(text);
    }

    /**
     * The qualified name of the class `jobClassKey` names, or `null` when
     * the key is not one of a class in a module, under `shared/` or of
     * the framework's own.
     */
    public static ofClassKey(jobClassKey: string): string | null
    {
        const nameStart = jobClassKey.lastIndexOf("#");

        if (nameStart === -1)
        {
            return null;
        }

        const moduleName = jobClassKey.startsWith(FrameworkJobRegistry.KEY_PREFIX)
            ? QualifiedJobName.FRAMEWORK_MODULE
            : QualifiedJobName.moduleOf(jobClassKey.slice(0, nameStart));

        if (moduleName === null)
        {
            return null;
        }

        const qualifiedName = `${moduleName}${QualifiedJobName.SEPARATOR}${jobClassKey.slice(nameStart + 1)}`;

        return QualifiedJobName.isWellFormed(qualifiedName) ? qualifiedName : null;
    }

    /** The module a class's file belongs to, from the file's path inside the application. */
    private static moduleOf(filePath: string): string | null
    {
        const segments = filePath.split("/");

        if (segments[0] === "modules" && segments.length >= 3)
        {
            return segments[1] ?? null;
        }

        if (segments[0] === "shared" && segments.length >= 2)
        {
            return QualifiedJobName.SHARED_MODULE;
        }

        return null;
    }
}
