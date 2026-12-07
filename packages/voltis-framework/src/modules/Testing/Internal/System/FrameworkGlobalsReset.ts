import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import { resetGlobalDatabaseManager } from "@voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import { resetGlobalUnitOfWorkEngine } from "@voltis/modules/Database/Internal/GlobalUnitOfWorkEngineAccessor";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { resetGlobalEncryptionManager } from "@voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { resetGlobalEventDispatcher } from "@voltis/modules/Events/Internal/GlobalEventDispatcherAccessor";
import { resetGlobalHashManager } from "@voltis/modules/Hashing/Internal/GlobalHashManagerAccessor";
import { resetGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { resetGlobalAuthManager } from "@voltis/modules/Auth/Internal/GlobalAuthManagerAccessor";
import { resetGlobalEmailVerifier } from "@voltis/modules/Auth/Internal/GlobalEmailVerifierAccessor";
import { resetGlobalMagicLinkManager } from "@voltis/modules/Auth/Internal/GlobalMagicLinkManagerAccessor";
import { resetGlobalPasswordManager } from "@voltis/modules/Auth/Internal/GlobalPasswordManagerAccessor";
import { resetGlobalMailManager } from "@voltis/modules/Mail/Internal/GlobalMailManagerAccessor";
import { resetGlobalQueueManager } from "@voltis/modules/Queue/Internal/GlobalQueueManagerAccessor";
import { resetCompiledArtefactsForTesting } from "@voltis/modules/System/CompiledArtefacts";
import { resetGlobalApplication } from "@voltis/modules/System/GlobalApplicationAccessor";
import { clearGlobalConfigState } from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { resetGlobalRuleRegistry } from "@voltis/modules/Validation/Internal/GlobalRuleRegistryAccessor";
import { resetGlobalNamedRuleResolver } from "@voltis/modules/Validation/Internal/GlobalRuleResolverAccessor";
import { resetGlobalValidationConfig } from "@voltis/modules/Validation/Internal/GlobalValidationConfigAccessor";

/**
 * Reset every framework global a real `Application` boot mutates — the
 * config tree, logger, hash / encryption / database / queue managers, the
 * event dispatcher, the unit of work, clock, validation registries, the global
 * Application, and compiled-artefact state — returning the process to a clean slate.
 * Safe to call when nothing was set: every reset is a no-op against an
 * empty slot.
 *
 * This is the ONE definition of the boot-isolation sweep. Both the
 * feature-test harness and any module-local test that runs a full boot
 * call it, so adding a new framework global means adding its reset here
 * once — never updating hand-maintained copies that can drift apart.
 */
export function resetFrameworkGlobals(): void
{
    // Reopen the slots' write surface first: a test that abandoned a
    // served app without a settled shutdown would otherwise leave every
    // slot reset below throwing SlotSealedError.
    GlobalServiceSlot.unsealBinds();

    clearGlobalConfigState();
    resetGlobalLogger();
    resetGlobalHashManager();
    resetGlobalEncryptionManager();
    resetGlobalEventDispatcher();
    resetGlobalDatabaseManager();
    // Also resets the Domain module's entity-ownership seam, which the
    // engine accessor binds with the engine.
    resetGlobalUnitOfWorkEngine();
    resetGlobalQueueManager();
    resetGlobalMailManager();
    resetGlobalAuthManager();
    resetGlobalPasswordManager();
    resetGlobalEmailVerifier();
    resetGlobalMagicLinkManager();
    resetBoundClock();
    resetGlobalRuleRegistry();
    resetGlobalNamedRuleResolver();
    resetGlobalValidationConfig();
    resetGlobalApplication();
    resetCompiledArtefactsForTesting();
}
