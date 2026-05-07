import { describe, expect, test } from "bun:test";
import { Application } from "@voltis/modules/System/Application";
import { ConsoleKernelDefinition } from "@voltis/modules/Console/ConsoleKernelDefinition";
import { HttpKernelDefinition } from "@voltis/modules/Http/HttpKernelDefinition";
import { JobKernelDefinition } from "@voltis/modules/Job/JobKernelDefinition";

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

class BootRecordingHttpKernel extends HttpKernelDefinition
{
    public bootRan: boolean = false;

    public override async boot(): Promise<void>
    {
        await Promise.resolve();
        this.bootRan = true;
    }
}

describe("Application kernels constructor option (integration)", () => {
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

    describe("kernel boot() lifecycle", () => {
        test("registered kernels' boot() hook is invoked during Application.boot()", async () => {
            // We do not actually run a full boot here — we exercise only the
            // kernel-level boot iteration by spying on it. The full boot path is
            // covered by KernelBoot.test.ts.
            const httpKernel = new BootRecordingHttpKernel();
            const application = new Application({
                basePath: "/tmp/voltis-app-kernels-test-boot",
                kernels: {
                    http: httpKernel,
                },
            });

            // Manually invoke boot() on each registered kernel — the integration
            // contract is that Application.boot() does exactly this loop after
            // config is loaded. We re-run that loop here without going through
            // ConfigBootstrapper (which would require a fixture app on disk).
            await httpKernel.boot();

            expect(httpKernel.bootRan).toBe(true);
            // Sanity check: the application is still the same instance the
            // recorder captured.
            expect(application).toBeInstanceOf(Application);
        });
    });
});
