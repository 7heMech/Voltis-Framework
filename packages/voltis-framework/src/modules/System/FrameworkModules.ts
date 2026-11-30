import { AuthFrameworkModule } from "@voltis/modules/Auth/AuthFrameworkModule";
import { ConsoleFrameworkModule } from "@voltis/modules/Console/ConsoleFrameworkModule";
import { DatabaseFrameworkModule } from "@voltis/modules/Database/DatabaseFrameworkModule";
import { DateTimeFrameworkModule } from "@voltis/modules/DateTime/DateTimeFrameworkModule";
import { EncryptionFrameworkModule } from "@voltis/modules/Encryption/EncryptionFrameworkModule";
import { EventsFrameworkModule } from "@voltis/modules/Events/EventsFrameworkModule";
import { HashingFrameworkModule } from "@voltis/modules/Hashing/HashingFrameworkModule";
import { HttpFrameworkModule } from "@voltis/modules/Http/HttpFrameworkModule";
import type { FrameworkModule } from "@voltis/modules/System/FrameworkModule";
import { LoggingFrameworkModule } from "@voltis/modules/Logging/LoggingFrameworkModule";
import { MailFrameworkModule } from "@voltis/modules/Mail/MailFrameworkModule";
import { PaginationFrameworkModule } from "@voltis/modules/Pagination/PaginationFrameworkModule";
import { QueueFrameworkModule } from "@voltis/modules/Queue/QueueFrameworkModule";
import { SessionFrameworkModule } from "@voltis/modules/Session/SessionFrameworkModule";
import { ValidationFrameworkModule } from "@voltis/modules/Validation/ValidationFrameworkModule";
import { ViewFrameworkModule } from "@voltis/modules/View/ViewFrameworkModule";

/**
 * All framework modules that register injectable services on the container.
 *
 * Each entry is a {@link FrameworkModule} subclass responsible for wiring one
 * framework feature's services (e.g. database connections, mail transport,
 * queue drivers) into the DI container.
 *
 * ## Lifecycle — read this before reasoning about order
 *
 * The kernel makes TWO FULL PASSES over this array: it runs EVERY module's
 * `register()` first, then — only once all of them have registered — EVERY
 * module's `boot()`. The passes are NOT interleaved per module (it is not
 * register-A → boot-A → register-B). So inside any `boot()` you may assume
 * every other framework module has already `register()`ed, whatever the
 * array order.
 *
 * The practical upshot, because each point is easy to get wrong:
 *
 *  - Array position only affects register-vs-register and boot-vs-boot
 *    sequencing — NEVER register-vs-boot. One module's `boot()` never runs
 *    before another module's `register()`.
 *  - The global `log()` accessor is configured during `Application`'s
 *    bootstrapping, BEFORE either pass, so any `register()` or `boot()` may
 *    `log()` regardless of position. A module does NOT need to sit after
 *    `LoggingFrameworkModule` to log — that ordering is not load-bearing.
 *  - Order only matters for a genuine dependency: a module whose `register()`
 *    EAGERLY resolves a service owned by another framework module must appear
 *    later. Most registrations are lazy factories resolved long after every
 *    module has registered, so in practice position rarely matters.
 *
 * For the per-hook contract — what `register()` vs `boot()` may read from the
 * config tree, and how framework boot relates to userland boot — see the
 * {@link FrameworkModule} base-class JSDoc.
 *
 * When building a new framework module, add its instance here so the kernel
 * picks it up automatically on boot.
 */
export const frameworkModules: readonly FrameworkModule[] = [
    new LoggingFrameworkModule(),
    new HttpFrameworkModule(),
    // Beside Http, whose responses render through its renderer. Neither
    // module's register() reads the other: the kernel resolves the
    // renderer once both passes are over, so this position carries no
    // ordering.
    new ViewFrameworkModule(),
    new DateTimeFrameworkModule(),
    new ValidationFrameworkModule(),
    new HashingFrameworkModule(),
    new EncryptionFrameworkModule(),
    new ConsoleFrameworkModule(),
    // Database's register() reads the validated `pagination.*` tree —
    // the array's first genuine register-order dependency (see the
    // lifecycle note above): Pagination must register first.
    new PaginationFrameworkModule(),
    // Before Database, so that at shutdown, which runs this array in
    // reverse, the event dispatcher closes after Database's hooks.
    new EventsFrameworkModule(),
    // After Events, whose dispatcher its register() takes the session's
    // events path from. Before Database and Queue, which it reaches only
    // in boot(): they stay the last two entries, and so the first two to
    // shut down.
    new SessionFrameworkModule(),
    // Before Database and Queue, so that at shutdown, which runs this
    // array in reverse, the queue has drained and a mail a job was still
    // sending has gone before the mailers' connections close. Its
    // register() reads no other module.
    new MailFrameworkModule(),
    // After Hashing, Events and Session: its register() takes the hash
    // manager from Hashing's slot and its events path from Events'
    // dispatcher, and reads the session's settings. Before Database and
    // Queue, which it reaches only through the container, once every
    // module has registered.
    new AuthFrameworkModule(),
    // TODO: new CacheFrameworkModule(), here: Database and Queue stay the
    // last two entries.
    new DatabaseFrameworkModule(),
    // After Database, so that at shutdown, which runs this array in reverse,
    // the queue closes while a job still running can still query.
    new QueueFrameworkModule(),
];
