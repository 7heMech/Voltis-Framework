import { describe, expect, spyOn, test } from "bun:test";
import { ConsoleKernelDefinition } from "@voltis/modules/Console/ConsoleKernelDefinition";
import { HttpKernelDefinition } from "@voltis/modules/Http/HttpKernelDefinition";
import { JobKernelDefinition } from "@voltis/modules/Job/JobKernelDefinition";
import { Application } from "@voltis/modules/System/main";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

// The boot-lifecycle tests drive the real Application.boot() pipeline against
// the minimal bootable app fixture (8 required config files + one module).
const minimalAppBasePath = FeatureTestHarness.fixturePath("minimal-app");

/**
 * Records `register()` invocations from each test kernel so we can assert
 * exactly which kernels were registered, in which order, and what each one
 * was handed.
 */
type RegistrationRecord = {
    readonly kind: "http" | "job" | "console";
    readonly application: Application;
};

class RegistrationRecorder
{
    public records: RegistrationRecord[] = [];
}

class RecordingHttpKernel extends HttpKernelDefinition
{
    public constructor(private readonly recorder: RegistrationRecorder)
    {
        super();
    }

    public override register(application: Application): void
    {
        this.recorder.records.push({ kind: "http", application: application });
    }
}

class RecordingJobKernel extends JobKernelDefinition
{
    public constructor(private readonly recorder: RegistrationRecorder)
    {
        super();
    }

    public override register(application: Application): void
    {
        this.recorder.records.push({ kind: "job", application: application });
    }
}

class RecordingConsoleKernel extends ConsoleKernelDefinition
{
    public constructor(private readonly recorder: RegistrationRecorder)
    {
        super();
    }

    public override register(application: Application): void
    {
        this.recorder.records.push({ kind: "console", application: application });
    }
}

describe("Application kernels constructor option (feature)", () => {
    FeatureTestHarness.installIsolation();

    describe("all three slots populated", () => {
        test("each slot's register() is called exactly once with the live Application", () => {
            const recorder = new RegistrationRecorder();

            const application = new Application({
                basePath: "/tmp/voltis-app-kernels-test-all-three",
                kernels: {
                    http: new RecordingHttpKernel(recorder),
                    job: new RecordingJobKernel(recorder),
                    console: new RecordingConsoleKernel(recorder),
                },
            });

            expect(recorder.records).toHaveLength(3);
            for (const record of recorder.records)
            {
                expect(record.application).toBe(application);
            }
        });

        test("registration order is deterministic: http first, then job, then console", () => {
            const recorder = new RegistrationRecorder();

            new Application({
                basePath: "/tmp/voltis-app-kernels-test-order",
                kernels: {
                    // Intentionally pass the slots in a non-natural order to confirm
                    // that registration order is driven by the per-slot reads in
                    // Application's constructor, not by the literal order in the
                    // user's source.
                    console: new RecordingConsoleKernel(recorder),
                    job: new RecordingJobKernel(recorder),
                    http: new RecordingHttpKernel(recorder),
                },
            });

            expect(recorder.records.map((record) => record.kind)).toEqual([
                "http",
                "job",
                "console",
            ]);
        });
    });

    describe("partial slot population", () => {
        test("only the http slot populated → only the http kernel registers", () => {
            const recorder = new RegistrationRecorder();

            new Application({
                basePath: "/tmp/voltis-app-kernels-test-http-only",
                kernels: {
                    http: new RecordingHttpKernel(recorder),
                },
            });

            expect(recorder.records).toHaveLength(1);
            expect(recorder.records[0]!.kind).toBe("http");
        });

        test("only the job slot populated → only the job kernel registers", () => {
            const recorder = new RegistrationRecorder();

            new Application({
                basePath: "/tmp/voltis-app-kernels-test-job-only",
                kernels: {
                    job: new RecordingJobKernel(recorder),
                },
            });

            expect(recorder.records).toHaveLength(1);
            expect(recorder.records[0]!.kind).toBe("job");
        });
    });

    describe("missing or empty kernels option", () => {
        test("no kernels option → no kernels registered, no error thrown", () => {
            const recorder = new RegistrationRecorder();

            expect(() => {
                new Application({
                    basePath: "/tmp/voltis-app-kernels-test-no-option",
                });
            }).not.toThrow();

            expect(recorder.records).toHaveLength(0);
        });

        test("empty kernels object → no kernels registered, no error thrown", () => {
            const recorder = new RegistrationRecorder();

            expect(() => {
                new Application({
                    basePath: "/tmp/voltis-app-kernels-test-empty-option",
                    kernels: {},
                });
            }).not.toThrow();

            expect(recorder.records).toHaveLength(0);
        });
    });

    describe("error path: a kernel's register() throws", () => {
        test("a register() failure surfaces from the Application constructor", () => {
            class ThrowingHttpKernel extends HttpKernelDefinition
            {
                public override register(): never
                {
                    throw new Error("register() blew up");
                }
            }

            expect(() => {
                new Application({
                    basePath: "/tmp/voltis-app-kernels-test-throw",
                    kernels: {
                        http: new ThrowingHttpKernel(),
                    },
                });
            }).toThrow("register() blew up");
        });
    });

    describe("kernel boot() lifecycle (against the real Application.boot() pipeline)", () => {
        test("Application.boot() awaits each registered kernel's boot() hook before SystemKernel finishes booting", async () => {
            // The contract under test: Application.boot() runs each
            // registered kernel definition's boot() lifecycle hook *before*
            // SystemKernel is constructed and booted. That ordering is silent
            // in production — there is no return value, no log line, no easy
            // way to spot a regression. The only observable difference is the
            // service container: it is published onto Application by
            // SystemKernel.boot(), so any access during kernel.boot() must
            // throw. We exploit that to prove the order from inside the
            // kernel itself.
            //
            // We deliberately drive the full Application.boot() pipeline
            // (config bootstrap → kernel.boot() loop → SystemKernel
            // construction) against the minimal app fixture. The Application
            // is constructed directly (not via FeatureApp.boot) so the test
            // can assert the state *between* construction and boot(); it is
            // adopted by the harness so its server and storage are still torn
            // down afterwards.
            let containerAccessDuringKernelBootThrew = false;

            class OrderProbingHttpKernel extends HttpKernelDefinition
            {
                public bootRan: boolean = false;
                private capturedApplication: Application | null = null;

                public override register(application: Application): void
                {
                    super.register(application);
                    this.capturedApplication = application;
                }

                public override async boot(): Promise<void>
                {
                    try
                    {
                        // SystemKernel has not booted yet, so the container
                        // getter must throw. If we ever reach the line after
                        // this without an exception, the kernel.boot() loop
                        // is running in the wrong place inside Application.boot().
                        void this.capturedApplication!.container;
                    }
                    catch
                    {
                        containerAccessDuringKernelBootThrew = true;
                    }

                    this.bootRan = true;
                }
            }

            const httpKernel = new OrderProbingHttpKernel();
            const application = new Application({
                basePath: minimalAppBasePath,
                kernels: {
                    http: httpKernel,
                },
            });
            FeatureApp.adopt(application, "minimal-app");

            // Sanity: register() ran in the constructor, so the kernel is
            // attached, but its boot() hook is reserved for Application.boot().
            expect(httpKernel.bootRan).toBe(false);

            await application.boot();

            expect(httpKernel.bootRan).toBe(true);
            expect(containerAccessDuringKernelBootThrew).toBe(true);

            // Confirm the boot finished cleanly — the container is published
            // and resolvable post-boot, so any future ordering regression
            // shows up as a hard failure rather than a silent reorder.
            expect(application.container).toBeDefined();
        });

        test("Application.boot() rejects with the kernel's error when a registered kernel's boot() hook throws", async () => {
            // The boot lifecycle invariant: a kernel definition's boot() hook
            // runs inside Application.boot()'s outer try/catch (between
            // config bootstrap and SystemKernel construction). If a kernel's
            // boot() throws, the application must surface that error to the
            // caller unchanged — never silently swallow it, never leave the
            // application in a half-booted state, never proceed to
            // SystemKernel construction.
            //
            // FatalBootErrorReporter writes a banner to console.error before
            // the re-throw. We silence it so the test output stays clean —
            // FatalBootErrorReporter.test.ts already covers the banner's
            // content. What this test pins is the propagation contract.

            const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);

            try
            {
                const kernelBootError = new Error("HttpKernel boot() exploded.");
                let bootHookRan = false;

                class ThrowingBootHttpKernel extends HttpKernelDefinition
                {
                    public override async boot(): Promise<void>
                    {
                        bootHookRan = true;
                        throw kernelBootError;
                    }
                }

                const application = new Application({
                    basePath: minimalAppBasePath,
                    kernels: {
                        http: new ThrowingBootHttpKernel(),
                    },
                });
                FeatureApp.adopt(application, "minimal-app");

                // Pin the failure path. A rejection alone could come from
                // anywhere in Application.boot() — config bootstrap, logger
                // configuration, CORS application — and any of those would
                // satisfy a bare `.rejects.toThrow()`. Asserting on the
                // exact thrown instance proves it came from the kernel's
                // boot() hook unchanged (no wrapping, no re-throw with a
                // different cause), and the bootHookRan flag proves the
                // hook actually ran rather than the test passing because
                // an earlier step failed for unrelated reasons.
                await expect(application.boot()).rejects.toBe(kernelBootError);
                expect(bootHookRan).toBe(true);
            }
            finally
            {
                consoleErrorSpy.mockRestore();
            }
        });
    });
});
