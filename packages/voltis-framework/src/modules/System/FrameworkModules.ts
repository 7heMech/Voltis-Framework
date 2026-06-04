import { DateTimeFrameworkModule } from "@voltis/modules/DateTime/DateTimeFrameworkModule";
import { EncryptionFrameworkModule } from "@voltis/modules/Encryption/EncryptionFrameworkModule";
import { HashingFrameworkModule } from "@voltis/modules/Hashing/HashingFrameworkModule";
import { HttpFrameworkModule } from "@voltis/modules/Http/HttpFrameworkModule";
import type { FrameworkModule } from "@voltis/modules/System/FrameworkModule";
import { LoggingFrameworkModule } from "@voltis/modules/Logging/LoggingFrameworkModule";
import { ValidationFrameworkModule } from "@voltis/modules/Validation/ValidationFrameworkModule";

/**
 * All framework modules that register injectable services on the container.
 *
 * Each entry is a {@link FrameworkModule} subclass responsible for wiring one
 * framework feature's services (e.g. database connections, mail transport,
 * queue drivers) into the DI container. Modules are registered in order,
 * after framework singletons and before userland module registration.
 *
 * Order matters: modules that depend on services owned by another framework
 * module should appear later in the list. Logging is registered first so any
 * framework module that wants to constructor-inject `Logger` can do so.
 *
 * When building a new framework module, add its instance here so the kernel
 * picks it up automatically on boot.
 */
export const frameworkModules: readonly FrameworkModule[] = [
    new LoggingFrameworkModule(),
    new HttpFrameworkModule(),
    new DateTimeFrameworkModule(),
    new ValidationFrameworkModule(),
    new HashingFrameworkModule(),
    new EncryptionFrameworkModule(),
    // TODO: new DatabaseFrameworkModule(),
    // TODO: new MailFrameworkModule(),
    // TODO: new QueueFrameworkModule(),
    // TODO: new CacheFrameworkModule(),
];
