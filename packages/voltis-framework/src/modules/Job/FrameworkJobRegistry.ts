import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { Lifetime } from "#voltis/modules/Container/Types/Lifetime";
import { FrameworkJobRegistrationError } from "#voltis/modules/Job/Errors/FrameworkJobRegistrationError";
import { JobProtocol } from "#voltis/modules/Job/JobProtocol";
import type { JobClass } from "#voltis/modules/Job/Types/JobClass";

/**
 * The framework's own jobs, by the key each is queued under. A scanned
 * class is found again by its class key, but the framework's classes are
 * not scanned, so each of its jobs is registered here under a
 * string-literal name, which a minifier never touches.
 *
 * A key reads `voltis#<Name>`, so `JobProtocol.jobNameOf()` reads the
 * job's name off it as it does off a class key. No scanned class has such
 * a key, since a class key begins with its file's path.
 *
 * A framework job is built through the container's framework factories,
 * so its dependencies come through its constructor, and its `handle()`
 * takes no parameters: method injection reads scanned metadata, which a
 * framework class has none of. An exception handler it names is a
 * framework class too, so it must have a framework factory of its own.
 *
 * One registry serves a boot. Internal: not exported from the module's
 * barrel.
 */
export class FrameworkJobRegistry
{
    public static readonly displayName: string = "FrameworkJobRegistry";

    /** What every key this registry gives starts with, and no key of an application's class does. */
    public static readonly KEY_PREFIX: string = "voltis#";

    private static readonly CLASS_NAME_PATTERN: RegExp = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

    private readonly classesByKey = new Map<string, JobClass>();

    private readonly keysByClass = new Map<JobClass, string>();

    /**
     * Registers `jobClass` under `jobName`, the class's name as a string
     * literal, and answers its key. The class must already have a
     * transient framework factory on `container`, under the same name,
     * and so must the exception handler it names, if it names one.
     */
    public register(container: ServiceContainer, jobClass: JobClass, jobName: string): string
    {
        if (JobProtocol.isJobClass(jobClass) === false)
        {
            throw new FrameworkJobRegistrationError(jobName, "not-a-job");
        }

        if (FrameworkJobRegistry.CLASS_NAME_PATTERN.test(jobName) === false)
        {
            throw new FrameworkJobRegistrationError(jobName, "invalid-name");
        }

        const key = `${FrameworkJobRegistry.KEY_PREFIX}${jobName}`;

        if (this.classesByKey.has(key))
        {
            throw new FrameworkJobRegistrationError(jobName, "duplicate-name");
        }

        if (this.keysByClass.has(jobClass))
        {
            throw new FrameworkJobRegistrationError(jobName, "duplicate-class");
        }

        // The framework's own registration, never a userland binding of the
        // class: a framework class is not scanned, so only its factory can
        // build it, whatever else binds it.
        if (container.findFrameworkFactoryLifetime(jobClass) !== Lifetime.TRANSIENT)
        {
            throw new FrameworkJobRegistrationError(jobName, "no-transient-factory");
        }

        const exceptionHandler = jobClass.exceptionHandler ?? null;

        if (exceptionHandler !== null && container.findFrameworkFactoryLifetime(exceptionHandler) === null)
        {
            throw new FrameworkJobRegistrationError(jobName, "exception-handler-not-registered");
        }

        this.classesByKey.set(key, jobClass);
        this.keysByClass.set(jobClass, key);

        return key;
    }

    /** The job class registered under `key`, or `null` when none is. */
    public findByKey(key: string): JobClass | null
    {
        return this.classesByKey.get(key) ?? null;
    }

    /** The key `jobClass` is registered under, or `null` when it is not one of the framework's jobs. */
    public keyOf(jobClass: unknown): string | null
    {
        return this.keysByClass.get(jobClass as JobClass) ?? null;
    }
}
