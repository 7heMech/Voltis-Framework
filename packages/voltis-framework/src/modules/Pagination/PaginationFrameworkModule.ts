import { config } from "@voltis/modules/Config/Helpers/config";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { PaginationConfigShape } from "@voltis/modules/Pagination/Config/PaginationConfig";
import { PaginationConfigMissingError } from "@voltis/modules/Pagination/Errors/PaginationConfigMissingError";
import { PaginationConfigValidator } from "@voltis/modules/Pagination/Internal/PaginationConfigValidator";
import { PaginationSettings } from "@voltis/modules/Pagination/PaginationSettings";
import { PaginationRequestReader } from "@voltis/modules/Pagination/Request/PaginationRequestReader";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";

/**
 * Config keys this module requires at boot — the whole of
 * `config/pagination.ts`. Each feeds `PaginationSettings`, so a missing
 * key would otherwise become a page size, a cursor protection or a
 * link window nobody chose; the check here makes the absence eager and
 * names the file to restore.
 */
const REQUIRED_PAGINATION_CONFIG_KEYS: readonly string[] = [
    "pagination.cursor",
    "pagination.defaultSize",
    "pagination.maxSize",
    "pagination.maxLinkWindow",
];

/**
 * Wires the Pagination module into the framework:
 *
 *   - `register()`  validates the `pagination.*` tree — presence, then
 *                   every value to its domain — builds the one
 *                   `PaginationSettings` and a `PaginationRequestReader`
 *                   over it, and registers both as framework singletons
 *                   so userland can constructor-inject either. The
 *                   module-pattern shape — validate, construct, register
 *                   in the first hook — so the settings are a real value
 *                   from the moment this module has registered.
 *
 *   - `boot()`      nothing: the tree is judged at register time.
 *
 *   - `shutdown()`  nothing: no resource is held.
 */
export class PaginationFrameworkModule extends FrameworkModule
{
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "PaginationFrameworkModule";

    public override register(container: ServiceContainer): void
    {
        for (const requiredKey of REQUIRED_PAGINATION_CONFIG_KEYS)
        {
            if (config.has(requiredKey) === false)
            {
                throw new PaginationConfigMissingError(requiredKey);
            }
        }

        const paginationConfig = config.getOrFail<PaginationConfigShape>("pagination");

        PaginationConfigValidator.validate(paginationConfig);

        const settings = PaginationSettings.fromConfig(paginationConfig);
        const requestReader = new PaginationRequestReader(settings);

        // The container only uses these classes as lookup tokens and
        // never calls `new` on them itself; the casts bridge the strict
        // variance on the constructor signature — the DatabaseManager
        // registration uses the same shape.
        container.registerFrameworkSingleton(
            PaginationSettings as unknown as ServiceConstructor<PaginationSettings>,
            settings,
            "PaginationSettings"
        );

        container.registerFrameworkSingleton(
            PaginationRequestReader as unknown as ServiceConstructor<PaginationRequestReader>,
            requestReader,
            "PaginationRequestReader"
        );
    }

    public override boot(_container: ServiceContainer): void
    {
        // The tree was judged at register time; nothing here waits on
        // the fully merged config.
    }

    public override shutdown(_container: ServiceContainer): void
    {
        // No teardown required — nothing held to release.
    }
}
