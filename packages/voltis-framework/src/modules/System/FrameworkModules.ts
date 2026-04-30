import type { FrameworkModule } from "@voltis/modules/System/FrameworkModule";

/**
 * All framework modules that register injectable services on the container.
 *
 * Each entry is a {@link FrameworkModule} subclass responsible for wiring one
 * framework feature's services (e.g. database connections, mail transport,
 * queue drivers) into the DI container. Modules are registered in order,
 * after framework singletons and before userland module registration.
 *
 * When building a new framework module, add its instance here so the kernel
 * picks it up automatically on boot.
 *
 * Example (once the Database module exists):
 *
 *   import { DatabaseFrameworkModule } from "@voltis/modules/Database/DatabaseFrameworkModule";
 *
 *   export const frameworkModules: readonly FrameworkModule[] = [
 *       new DatabaseFrameworkModule(),
 *   ];
 */
export const frameworkModules: readonly FrameworkModule[] = [
    // TODO: new DatabaseFrameworkModule(),
    // TODO: new MailFrameworkModule(),
    // TODO: new QueueFrameworkModule(),
    // TODO: new CacheFrameworkModule(),
];
