import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { resolve as resolvePath } from "node:path";
import { rm } from "node:fs/promises";
import { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import { config } from "#voltis/modules/Config/Helpers/config";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { ConsoleConfigMissingError } from "#voltis/modules/Console/Config/ConsoleConfigMissingError";
import { DatabaseBootCheckFailedError } from "#voltis/modules/Database/Errors/DatabaseBootCheckFailedError";
import { DatabaseConfigMissingError } from "#voltis/modules/Database/Errors/DatabaseConfigMissingError";
import { DateTimeConfigMissingError } from "#voltis/modules/DateTime/Errors/DateTimeConfigMissingError";
import { EncryptionConfigMissingError } from "#voltis/modules/Encryption/Errors/EncryptionConfigMissingError";
import { HashingConfigMissingError } from "#voltis/modules/Hashing/Errors/HashingConfigMissingError";
import { CorsConfigMissingError } from "#voltis/modules/Http/Cors/CorsConfigMissingError";
import { CorsRequestProcessor } from "#voltis/modules/Http/Cors/CorsRequestProcessor";
import { HttpConfigMissingError } from "#voltis/modules/Http/Config/HttpConfigMissingError";
import { Router } from "#voltis/modules/Http/main";
import { LoggingConfigMissingError } from "#voltis/modules/Logging/Config/LoggingConfigMissingError";
import { MailConfigMissingError } from "#voltis/modules/Mail/Errors/MailConfigMissingError";
import { PaginationConfigMissingError } from "#voltis/modules/Pagination/Errors/PaginationConfigMissingError";
import { QueueConfigMissingError } from "#voltis/modules/Queue/Errors/QueueConfigMissingError";
import { SessionConfigMissingError } from "#voltis/modules/Session/Errors/SessionConfigMissingError";
import { AppConfigMissingError } from "#voltis/modules/System/Config/AppConfigMissingError";
import { ValidationConfigMissingError } from "#voltis/modules/Validation/Config/ValidationConfigMissingError";
import { createRequestContext } from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { Application } from "#voltis/modules/System/main";
import { app } from "#voltis/modules/System/Helpers/app";
import { ConfigBootAppFixture } from "../Support/ConfigBootAppFixture";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { ConfigModule as RegisterVisibilityConfigModule } from "../fixtures/config-boot/application-boot-register-visibility/modules/Config/ConfigModule";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

// The two scenarios that stay committed: register-visibility because this
// suite imports its ConfigModule class above (composing would fork the class
// into a second module instance and sever the static-state identity the
// assertions read through), and app-missing-port because its deliberately
// incomplete tree IS the scenario.
const registerVisibilityFixturePath = FeatureTestHarness.fixturePath("config-boot/application-boot-register-visibility");
const appMissingPortFixturePath = FeatureTestHarness.fixturePath("config-boot/application-boot-app-missing-port");

const SCOPED_ENV_VAR_NAMES = ["APP_NAME", "APP_ENV", "APP_HOSTNAME", "APP_PORT"] as const;

// The base and runtime scenarios are composed per test. Bun caches dynamic
// imports per absolute path, so re-importing one fixture directory across
// boots would retain the module-eval-time env() results from the first boot —
// a fresh composed root per boot keeps each test's env values honest.
describe("Application boot (config, feature)", () => {
    // Snapshot/restore the scoped env vars and reset every framework global
    // around each test, so an env value or booted-app global never bleeds
    // between scenarios.
    FeatureTestHarness.installIsolation({ envVars: SCOPED_ENV_VAR_NAMES });

    afterEach(async () => {
        // Clean up module-discovery artefacts (e.g. storage/) the raw
        // Application boots in this suite create in the two COMMITTED
        // fixtures. Composed roots need no sweep here — installIsolation
        // removes each one whole.
        await rm(resolvePath(registerVisibilityFixturePath, "storage"), {
            recursive: true,
            force: true,
        });
        await rm(resolvePath(appMissingPortFixturePath, "storage"), {
            recursive: true,
            force: true,
        });
    });

    describe("base fixture — boot wires environment methods, app(), and DI singletons", () => {
        test("boot loads env + config + modules end-to-end and Application exposes environment methods", async () => {
            Bun.env.APP_ENV = "test";
            const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

            try
            {
                const applicationRoot = await ConfigBootAppFixture.composeBase();
                const application = new Application({ basePath: applicationRoot });
                await application.boot();

                expect(application.currentEnvironment()).toBe("test");
                expect(application.isTesting()).toBe(true);
                expect(application.isProduction()).toBe(false);
                expect(application.isDevelopment()).toBe(false);
            }
            finally
            {
                consoleLogSpy.mockRestore();
            }
        });

        test("a userland module's config() contribution is merged into the tree by boot — the observable modules-loaded signal", async () => {
            const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

            try
            {
                const applicationRoot = await ConfigBootAppFixture.composeBase();
                const application = new Application({ basePath: applicationRoot });
                await application.boot();

                // The `calendar` namespace exists NOWHERE in config/ files —
                // its only source is the Calendar module's config() hook. So
                // these values being in the tree proves the whole chain ran:
                // module discovery found the module, its config() hook was
                // invoked, and the contribution was merged. Both keys are
                // asserted so a partial merge (namespace present, object
                // dropped) cannot pass.
                expect(application.config<string>("calendar.defaultView")).toBe("week");
                expect(application.config<number>("calendar.limit")).toBe(25);
            }
            finally
            {
                consoleLogSpy.mockRestore();
            }
        });

        test("the app() global helper returns the same Application instance that was constructed (NOT a copy)", async () => {
            const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

            try
            {
                const applicationRoot = await ConfigBootAppFixture.composeBase();
                const application = new Application({ basePath: applicationRoot });

                // Published to the global accessor at construction time, before boot() runs.
                expect(app()).toBe(application);

                await application.boot();

                expect(app()).toBe(application);
            }
            finally
            {
                consoleLogSpy.mockRestore();
            }
        });

        test("app() returns a fully-initialised Application instance immediately after construction (regression: setGlobalApplication must run after all fields are assigned)", async () => {
            const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

            try
            {
                const applicationRoot = await ConfigBootAppFixture.composeBase();
                const application = new Application({ basePath: applicationRoot });

                // Access via app() immediately after construction — before boot().
                // This is a regression test: setGlobalApplication() must run AFTER
                // all constructor fields are assigned, not before, so the instance
                // returned by app() is complete and usable.
                const globalApp = app();

                // These getters must return valid values, not undefined.
                // If setGlobalApplication runs too early, these would be undefined
                // because the fields haven't been assigned yet.
                expect(globalApp.applicationBasePath).toBe(applicationRoot);

                // container should throw pre-boot (it's gated by booted flag)
                expect(() => globalApp.container).toThrow(/before the application has booted/);

                // But the instance we got IS the same as the one we constructed
                expect(globalApp).toBe(application);
            }
            finally
            {
                consoleLogSpy.mockRestore();
            }
        });

        test("Application is bound in the container as a framework singleton so modules can resolve it via DI", async () => {
            const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

            try
            {
                const applicationRoot = await ConfigBootAppFixture.composeBase();
                const application = new Application({ basePath: applicationRoot });
                await application.boot();

                // The ServiceConstructor type requires a `(...args: unknown[])` constructor
                // signature that Application's specific `(options: ApplicationOptions)`
                // constructor does not satisfy under strict variance — a documented
                // pre-existing quirk of the container type. The cast is safe because the
                // container only uses the class as a token identity.
                const resolvedApplication = await application.container.resolve(
                    Application as unknown as ServiceConstructor<Application>
                );

                expect(resolvedApplication).toBe(application);
            }
            finally
            {
                consoleLogSpy.mockRestore();
            }
        });

        test("ConfigRepository is bound in the container as a framework singleton so modules can resolve it via DI", async () => {
            const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

            try
            {
                const applicationRoot = await ConfigBootAppFixture.composeBase();
                const application = new Application({ basePath: applicationRoot });
                await application.boot();

                const resolvedRepository = await application.container.resolve(
                    ConfigRepository
                );

                expect(resolvedRepository).toBeInstanceOf(ConfigRepository);
                expect(resolvedRepository.get<string>("app.name")).toBe("AppBootFixture");
            }
            finally
            {
                consoleLogSpy.mockRestore();
            }
        });

        test("boot configures global CORS from config/cors.ts so the config tree is the source of truth", async () => {
            const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

            try
            {
                const applicationRoot = await ConfigBootAppFixture.composeBase();
                const application = new Application({ basePath: applicationRoot });
                await application.boot();

                const resolvedCorsRequestProcessor = await application.container.resolve(CorsRequestProcessor);
                const router = new Router();

                router.get("/cors-check", (context) => {
                    return context.response.text("ok");
                });
                router.compile(createTestServiceContainer());

                const context = createRequestContext("/cors-check", {
                    headers: {
                        Origin: "http://frontend.voltis.test",
                    },
                });

                const routeResolveResult = router.resolve(context);
                resolvedCorsRequestProcessor.prepareRequestState(context, router, routeResolveResult);

                await resolvedCorsRequestProcessor.handle(context, async () => {
                    return context.response.text("ok");
                });

                expect(config<unknown>("cors")).toEqual({
                    origins: ["http://frontend.voltis.test"],
                    methods: "*",
                    headers: "*",
                });
                expect(context.response.headers.get("Access-Control-Allow-Origin")).toBe(
                    "http://frontend.voltis.test"
                );
            }
            finally
            {
                consoleLogSpy.mockRestore();
            }
        });

        // The pre-boot guard cases never boot, so the basePath is never read
        // beyond construction — the committed minimal-app root keeps them
        // synchronous with no compose step.
        test("throws when Application.container is accessed before boot() (pre-boot guard)", () => {
            const application = new Application({ basePath: FeatureTestHarness.fixturePath("minimal-app") });

            expect(() => application.container).toThrow(/before the application has booted/);
        });

        test("throws when Application.config-based methods are called BEFORE boot() (pre-boot guard)", () => {
            const application = new Application({ basePath: FeatureTestHarness.fixturePath("minimal-app") });

            expect(() => application.currentEnvironment()).toThrow(/config has not been loaded yet/);
            expect(() => application.config("app.port")).toThrow(/config has not been loaded yet/);
        });

        test("throws when Application.serverUrl / serverPort are read before the server is bound (pre-run guard)", () => {
            // Both are only meaningful after run() binds the listener — the
            // OS-assigned port (app.port = 0) does not exist until then.
            const application = new Application({ basePath: FeatureTestHarness.fixturePath("minimal-app") });

            expect(() => application.serverUrl).toThrow(/before the application has booted and run/);
            expect(() => application.serverPort).toThrow(/before the application has booted and run/);
        });

        test("serverUrl / serverPort throw the Application's own 'booted and run' message after boot() but before run() — not the lower-level HTTP server message", async () => {
            const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

            try
            {
                const applicationRoot = await ConfigBootAppFixture.composeBase();
                const application = new Application({ basePath: applicationRoot });
                await application.boot();

                // Booted but never run(): the listener is not bound. The guard
                // tracks run state, not just boot state, so it surfaces the
                // Application-layer message rather than leaking the HttpServer's
                // own "before the HTTP server has started" message to the caller.
                expect(() => application.serverUrl).toThrow(/before the application has booted and run/);
                expect(() => application.serverPort).toThrow(/before the application has booted and run/);
            }
            finally
            {
                consoleLogSpy.mockRestore();
            }
        });
    });

    describe("runtime fixture — env values flow through config() and app.config()", () => {
        test("Application.config() and the global config() helper both resolve against the same repository (env values reach app-level config)", async () => {
            Bun.env.APP_ENV = "production";
            Bun.env.APP_PORT = "9000";
            const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

            try
            {
                const applicationRoot = await ConfigBootAppFixture.composeRuntime();
                const application = new Application({ basePath: applicationRoot });
                await application.boot();

                expect(application.config<number>("app.port")).toBe(9000);
                expect(config<number>("app.port")).toBe(9000);
                expect(application.config<string>("app.environment")).toBe("production");
                expect(config<string>("app.environment")).toBe("production");
            }
            finally
            {
                consoleLogSpy.mockRestore();
            }
        });
    });

    describe("register-visibility fixture — module config() contributions are merged before register()", () => {
        test("a module's register() sees both the app-level config and its own contributed namespace (merge-before-register)", async () => {
            // The plan locks in: config() hook runs before register() on every module.
            // This fixture records what register() observes to pin the ordering and
            // the fact that the merged tree already carries both app and module config.
            Bun.env.APP_PORT = "5555";
            const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);

            try
            {
                const application = new Application({ basePath: registerVisibilityFixturePath });
                await application.boot();

                // Copy to locals so TypeScript keeps the declared `number | undefined`
                // / `string | undefined` types instead of narrowing against the static
                // field's control-flow state.
                const recordedPort: number | undefined = RegisterVisibilityConfigModule.recordedPortDuringRegister;
                const recordedCalendar: string | undefined = RegisterVisibilityConfigModule.recordedCalendarDuringRegister;

                expect(recordedPort).toBe(5555);
                expect(recordedCalendar).toBe("week");
            }
            finally
            {
                consoleLogSpy.mockRestore();
            }
        });
    });

    describe("required config files — boot fails loud with a file-specific *ConfigMissingError when one is missing", () => {
        // Policy: every file in config/ is REQUIRED in every environment.
        // Deleting one because a feature looks "unused" is a deployment error,
        // never a supported lighter-weight mode — so the boot must fail loud,
        // naming the missing file, rather than silently degrading (the old
        // behaviour for app/cors/logging/validation).
        //
        // Each case composes a fresh base app and deletes one config file from it,
        // drives the real Application.boot() pipeline, and asserts the EXACT
        // error class for that file — not merely that "boot threw". That
        // instanceof assertion pins the failure path: removing config/app.ts
        // must throw AppConfigMissingError specifically, so a regression that
        // re-introduced a silent fallback for one file could not pass by
        // tripping a different file's missing-config error.

        const BOOT_DID_NOT_THROW = Symbol("boot-did-not-throw");

        // Composes a fresh base app, deletes one config file from the
        // COMPOSED COPY — the committed tree is never touched — then drives
        // the real Application.boot() pipeline and returns whatever the boot
        // threw (or the BOOT_DID_NOT_THROW sentinel). `configureBeforeBoot`
        // lets a case wire the Application up first — e.g. configure CORS in
        // code — to prove the file is still required regardless.
        async function captureBootErrorWithoutConfigFile(
            configFileName: string,
            configureBeforeBoot?: (application: Application) => void
        ): Promise<unknown>
        {
            const applicationRoot = await ConfigBootAppFixture.composeBase();
            await rm(resolvePath(applicationRoot, "config", configFileName));

            // Both the Phase 1 bootstrap logger (console.log) and the
            // FatalBootErrorReporter banner (console.error) are silenced so
            // the deliberate boot failure does not pollute test output.
            const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);

            let capturedError: unknown = BOOT_DID_NOT_THROW;

            try
            {
                const application = new Application({ basePath: applicationRoot });
                configureBeforeBoot?.(application);
                await application.boot();
            }
            catch (error)
            {
                capturedError = error;
            }
            finally
            {
                consoleErrorSpy.mockRestore();
                consoleLogSpy.mockRestore();
            }

            return capturedError;
        }

        test("missing config/app.ts → AppConfigMissingError naming the absent app.hostname key (no silent 0.0.0.0:80 fallback)", async () => {
            const error = await captureBootErrorWithoutConfigFile("app.ts");

            expect(error).toBeInstanceOf(AppConfigMissingError);
            expect((error as Error).message).toContain("config/app.ts");
            expect((error as Error).message).toContain("app.hostname");
        });

        test("missing config/logging.ts → LoggingConfigMissingError naming the absent file (no silent fall-through to the bootstrap console logger)", async () => {
            const error = await captureBootErrorWithoutConfigFile("logging.ts");

            expect(error).toBeInstanceOf(LoggingConfigMissingError);
            expect((error as Error).message).toContain("config/logging.ts");
        });

        test("missing config/cors.ts → CorsConfigMissingError naming the absent file (no silent skip of CORS configuration)", async () => {
            const error = await captureBootErrorWithoutConfigFile("cors.ts");

            expect(error).toBeInstanceOf(CorsConfigMissingError);
            expect((error as Error).message).toContain("config/cors.ts");
        });

        test("missing config/validation.ts → ValidationConfigMissingError naming the absent maxArrayItems key (no silent internal-default cap)", async () => {
            const error = await captureBootErrorWithoutConfigFile("validation.ts");

            expect(error).toBeInstanceOf(ValidationConfigMissingError);
            expect((error as Error).message).toContain("config/validation.ts");
            expect((error as Error).message).toContain("validation.maxArrayItems");
        });

        test("missing config/http.ts → HttpConfigMissingError naming the absent file (no silent direct-connection fallback)", async () => {
            // HttpFrameworkModule.register() guards with `config.has(\"http\")`
            // and throws HttpConfigMissingError before reading maxBodySize or
            // trusted-proxy settings. Pinning the exact class proves the
            // failure is the HTTP namespace being absent — not a different
            // module tripping first — and the message naming config/http.ts
            // is the actionable fix the developer needs.
            const error = await captureBootErrorWithoutConfigFile("http.ts");

            expect(error).toBeInstanceOf(HttpConfigMissingError);
            expect((error as Error).message).toContain("config/http.ts");
            expect((error as Error).message).toContain("'http' config");
        });

        test("missing config/hashing.ts → HashingConfigMissingError naming the absent hashing.default key (no silent Argon2 default)", async () => {
            // HashingFrameworkModule.register() loops REQUIRED_HASHING_CONFIG_KEYS
            // and throws on the first absent key. With the whole file gone the
            // first key — hashing.default — is the one that trips, so the
            // missingKey field pins which validator path fired rather than
            // merely that hashing config was incomplete.
            const error = await captureBootErrorWithoutConfigFile("hashing.ts");

            expect(error).toBeInstanceOf(HashingConfigMissingError);
            expect((error as HashingConfigMissingError).missingKey).toBe("hashing.default");
            expect((error as Error).message).toContain("config/hashing.ts");
            expect((error as Error).message).toContain("hashing.default");
        });

        test("missing config/encryption.ts → EncryptionConfigMissingError naming the absent encryption.default key (config/app.ts stays present, so the app-key loop is not what trips)", async () => {
            // EncryptionFrameworkModule.register() validates the encryption.*
            // namespace before the app.key / app.previousKeys loop. config/app.ts
            // is left in place, so the encryption.* keys are the only ones
            // missing — the missingKey field must name encryption.default
            // (the first encryption key), confirming the encryption-namespace
            // loop fired rather than the later app-key loop.
            const error = await captureBootErrorWithoutConfigFile("encryption.ts");

            expect(error).toBeInstanceOf(EncryptionConfigMissingError);
            expect((error as EncryptionConfigMissingError).missingKey).toBe("encryption.default");
            expect((error as Error).message).toContain("config/encryption.ts");
            expect((error as Error).message).toContain("encryption.default");
        });

        test("missing config/datetime.ts → DateTimeConfigMissingError naming the absent datetime.iso.precision key (validated in boot(), not register())", async () => {
            // Unlike the other modules, DateTimeFrameworkModule validates its
            // required keys in boot() rather than register(). Because the
            // kernel runs every module's register() before any boot(), this
            // proves the missing-file check still fires in the boot pass — and
            // the missingKey field names datetime.iso.precision, the first key,
            // pinning the boot-time validator path specifically.
            const error = await captureBootErrorWithoutConfigFile("datetime.ts");

            expect(error).toBeInstanceOf(DateTimeConfigMissingError);
            expect((error as DateTimeConfigMissingError).missingKey).toBe("datetime.iso.precision");
            expect((error as Error).message).toContain("config/datetime.ts");
            expect((error as Error).message).toContain("datetime.iso.precision");
        });

        test("missing config/console.ts → ConsoleConfigMissingError naming the absent console.ansi key (no silent default console behaviour)", async () => {
            // ConsoleFrameworkModule.register() loops REQUIRED_CONSOLE_CONFIG_KEYS
            // and throws on the first absent key — console.ansi. Booting a
            // real Application proves the module is actually wired into
            // FrameworkModules.ts: the unit tier calls register() directly,
            // so only this case fails if the module is ever dropped from
            // the boot array.
            const error = await captureBootErrorWithoutConfigFile("console.ts");

            expect(error).toBeInstanceOf(ConsoleConfigMissingError);
            expect((error as ConsoleConfigMissingError).missingKey).toBe("console.ansi");
            expect((error as Error).message).toContain("config/console.ts");
            expect((error as Error).message).toContain("console.ansi");
        });

        test("missing config/database.ts → DatabaseConfigMissingError naming the absent database.default key (no silent no-database assumption)", async () => {
            // DatabaseFrameworkModule.register() loops REQUIRED_DATABASE_CONFIG_KEYS
            // and throws on the first absent key — database.default. An app
            // that genuinely uses no database still declares that explicitly
            // (default: null in config/database.ts); a missing FILE is a
            // deployment error, and the missingKey field pins which validator
            // path fired rather than merely that boot threw.
            const error = await captureBootErrorWithoutConfigFile("database.ts");

            expect(error).toBeInstanceOf(DatabaseConfigMissingError);
            expect((error as DatabaseConfigMissingError).missingKey).toBe("database.default");
            expect((error as Error).message).toContain("config/database.ts");
        });

        test("missing config/pagination.ts → PaginationConfigMissingError naming the absent pagination.cursor key (no stand-in page size or cursor protection)", async () => {
            // PaginationFrameworkModule.register() loops REQUIRED_PAGINATION_CONFIG_KEYS
            // and throws on the first absent key — pagination.cursor. The
            // page-size default and ceiling are app decisions with no
            // framework stand-in, so a missing FILE is a deployment error;
            // the missingKey field pins which validator path fired rather
            // than merely that boot threw. Booting a real Application proves
            // the module is wired into FrameworkModules.ts — the module tier
            // calls register() directly.
            const error = await captureBootErrorWithoutConfigFile("pagination.ts");

            expect(error).toBeInstanceOf(PaginationConfigMissingError);
            expect((error as PaginationConfigMissingError).missingKey).toBe("pagination.cursor");
            expect((error as Error).message).toContain("config/pagination.ts");
        });

        test("missing config/queue.ts → QueueConfigMissingError naming the absent queue.default key (no silent sync driver running every job inside its request)", async () => {
            // QueueFrameworkModule.register() loops its required keys and
            // throws on the first absent one, queue.default. Without the
            // file, a stand-in default would quietly run every queued job
            // inside the request that queued it, so a missing FILE is a
            // deployment error. Booting a real Application proves the module
            // is wired into FrameworkModules.ts, which the module tier, calling
            // register() directly, cannot.
            const error = await captureBootErrorWithoutConfigFile("queue.ts");

            expect(error).toBeInstanceOf(QueueConfigMissingError);
            expect((error as QueueConfigMissingError).missingKey).toBe("queue.default");
            expect((error as Error).message).toContain("config/queue.ts");
        });

        test("missing config/session.ts → SessionConfigMissingError naming the absent session.driver key (no session cookie or store the app never chose)", async () => {
            // SessionFrameworkModule.register() loops its required keys and
            // throws on the first absent one, session.driver. Without the
            // file, a stand-in would pick the session cookie's name and its
            // store for the app, so a missing FILE is a deployment error.
            // Booting a real Application proves the module is wired into
            // FrameworkModules.ts, which the module tier cannot.
            const error = await captureBootErrorWithoutConfigFile("session.ts");

            expect(error).toBeInstanceOf(SessionConfigMissingError);
            expect((error as SessionConfigMissingError).missingKey).toBe("session.driver");
            expect((error as Error).message).toContain("config/session.ts");
        });

        test("missing config/mail.ts → MailConfigMissingError naming the absent mail.default key (no mailer the app never chose)", async () => {
            // MailFrameworkModule.register() loops its required keys and
            // throws on the first absent one, mail.default. Without the
            // file, a stand-in would choose where the app's mail goes, so a
            // missing FILE is a deployment error. Booting a real Application
            // proves the module is wired into FrameworkModules.ts, which the
            // module tier cannot.
            const error = await captureBootErrorWithoutConfigFile("mail.ts");

            expect(error).toBeInstanceOf(MailConfigMissingError);
            expect((error as MailConfigMissingError).missingKey).toBe("mail.default");
            expect((error as Error).message).toContain("config/mail.ts");
        });

        test("config/cors.ts stays required even when CORS is configured programmatically via app.cors() — the has(\"cors\") guard runs before the corsConfigured short-circuit", async () => {
            // Pins the documented invariant that config/cors.ts is part of
            // the config contract regardless of how the policy is supplied.
            // The application configures CORS in code first (corsConfigured
            // becomes true), then boots with cors.ts removed. If the
            // has("cors") check were ever reordered to run after the
            // corsConfigured short-circuit, the programmatic path would skip
            // it and boot would succeed — this test fails the moment that
            // happens, rather than the contract eroding silently.
            const error = await captureBootErrorWithoutConfigFile("cors.ts", (application) => {
                application.cors({
                    origins: ["http://127.0.0.1"],
                    methods: "*",
                    headers: "*",
                });
            });

            expect(error).toBeInstanceOf(CorsConfigMissingError);
            expect((error as Error).message).toContain("config/cors.ts");
        });

        test("config/app.ts present but missing the app.port key → AppConfigMissingError names app.port specifically (pins the per-key check, not just whole-file absence)", async () => {
            // The application-boot-app-missing-port fixture ships a
            // config/app.ts that defines app.hostname but omits app.port.
            // Whole-file-absent coverage trips on app.hostname first, so this
            // is the only case that guards the second entry in
            // REQUIRED_APP_CONFIG_KEYS: drop the app.port check and this boot
            // would no longer fail with AppConfigMissingError for app.port.
            const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);

            let capturedError: unknown = BOOT_DID_NOT_THROW;

            try
            {
                await new Application({ basePath: appMissingPortFixturePath }).boot();
            }
            catch (error)
            {
                capturedError = error;
            }
            finally
            {
                consoleErrorSpy.mockRestore();
                consoleLogSpy.mockRestore();
            }

            expect(capturedError).toBeInstanceOf(AppConfigMissingError);
            expect((capturedError as AppConfigMissingError).missingKey).toBe("app.port");
            expect((capturedError as Error).message).toContain("app.port");
        });
    });

    describe("database boot check under require — reachability promoted to a boot failure", () => {
        test("bootCheck \"require\" with an unreachable target aborts the real boot with DatabaseBootCheckFailedError naming the connection", async () => {
            // The composed override points `primary` at a refused
            // loopback port (port 1 — immediate ECONNREFUSED), so the
            // full boot pipeline — config load, every module's
            // register(), then the Database module's boot-time
            // liveness gate — aborts deterministically with no server
            // and no timeout wait. Warn-mode continuation is
            // deliberately NOT re-proven here: the module integration
            // tier owns it; this case exists because only a real
            // Application.boot() proves the require-mode abort
            // actually stops a boot.
            const applicationRoot = await FeatureFixtureComposer.compose("minimal-app", {
                "config/database.ts": {
                    copyFrom: FeatureFixtureComposer.overridePath("config-boot", "database-require-refused-port.ts"),
                },
            });

            const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);
            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);

            let capturedError: unknown = null;

            try
            {
                const application = new Application({ basePath: applicationRoot });
                await application.boot();
            }
            catch (error)
            {
                capturedError = error;
            }
            finally
            {
                consoleErrorSpy.mockRestore();
                consoleLogSpy.mockRestore();
            }

            expect(capturedError).toBeInstanceOf(DatabaseBootCheckFailedError);
            expect((capturedError as DatabaseBootCheckFailedError).connectionName).toBe("primary");
            expect((capturedError as Error).message).toContain("'database.bootCheck' is \"require\"");
        });
    });
});
