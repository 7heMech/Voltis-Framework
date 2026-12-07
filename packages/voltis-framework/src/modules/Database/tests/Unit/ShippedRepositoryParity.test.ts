import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Drift guard over the REAL shipped artefacts, not a fixture: the
 * create-voltis template is the canonical userland blueprint and the
 * example-app is its populated expression, and every shared BASE — a
 * file a new app's classes extend — is kept byte-identical between the
 * two: the domain bases, the application bases, the two repository
 * bases and the console command base. The app's wiring under `shared/`
 * may differ, since the example-app keeps its demos there:
 * `SharedModule.ts`, `Interface/Middleware/*`, the Vue application's
 * shell with its controller and routes, and the front end's entry,
 * client, router, page route type, record of who is signed in and
 * handling of errors no code caught under `resources/`.
 *
 * The repository bases matter most: every concrete repository extends
 * one of them, never the framework directly, so a silent fork between
 * the copies would scaffold new apps from one contract while the
 * showcase app demonstrates another.
 *
 * The sibling `Schema/` directory is pinned beside them: it is where
 * `create:table` writes a declaration and where `schema:validate`
 * looks for them, so both shipped trees keep it present through an
 * empty `.gitkeep` before the first table exists.
 *
 * The starter kit's `modules/Users/` is held the same way: the files a
 * new app's sign-in starts from that the example app shows unchanged,
 * above all the request classes, which decide what a sign-up, a reset
 * or a change of address passes to the framework, and the password
 * pages. A file the example app extends with its demos is named in a
 * list of its own, so a new kit file joins one list or the other.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

function resolveShippedPath(repositoryRelativePath: string): string
{
    return fileURLToPath(new URL(repositoryRelativePath, repositoryRoot));
}

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(resolveShippedPath(repositoryRelativePath), "utf-8");
}

const TEMPLATE_SHARED_PATH = "packages/create-voltis/template/shared/";
const EXAMPLE_APP_SHARED_PATH = "apps/example-app/shared/";

/** Every shared base, by its path under `shared/`. */
const SHARED_BASE_PATHS = [
    "Application/Events/ApplicationEvent.ts",
    "Application/Events/Publisher.ts",
    "Application/Handlers/Handler.ts",
    "Application/Jobs/Job.ts",
    "Application/Listeners/Listener.ts",
    "Application/Listeners/Subscriber.ts",
    "Application/Mail/MailMessage.ts",
    "Application/Services/Service.ts",
    "Domain/AggregateRoot.ts",
    "Domain/DomainEvent.ts",
    "Domain/Entity.ts",
    "Domain/ValueObject.ts",
    "Infrastructure/Persistence/AggregateRepository.ts",
    "Infrastructure/Persistence/TableRepository.ts",
    "Interface/Commands/ConsoleCommand.ts",
] as const;

/** The template's shared files that are app wiring, which the example-app may extend with its demos. */
const SHARED_WIRING_PATHS = [
    "Interface/Controllers/AppShellController.ts",
    "Interface/Routes/csrf.routes.ts",
    "Interface/Routes/shell.routes.ts",
    "Interface/Views/AppShellView.ts",
    "SharedModule.ts",
    "resources/PageRoute.ts",
    "resources/UncaughtErrors.ts",
    "resources/auth.ts",
    "resources/client.ts",
    "resources/main.ts",
    "resources/router.ts",
] as const;

const SHIPPED_SHARED_PATHS = [TEMPLATE_SHARED_PATH, EXAMPLE_APP_SHARED_PATH] as const;

const SCHEMA_DIRECTORY_PATH = "Infrastructure/Persistence/Schema/";

const TEMPLATE_USERS_PATH = "packages/create-voltis/template/modules/Users/";
const EXAMPLE_APP_USERS_PATH = "apps/example-app/modules/Users/";

/** Every kit file the example app ships unchanged, by its path under `modules/Users/`. */
const KIT_FILES_KEPT_THE_SAME = [
    "Application/Mail/ExpiryPhrase.ts",
    "Application/Mail/ResetPasswordMail.ts",
    "Interface/Controllers/EmailChangeController.ts",
    "Interface/Controllers/EmailVerificationController.ts",
    "Interface/Requests/ChangeEmailInput.ts",
    "Interface/Requests/ChangeEmailRequest.ts",
    "Interface/Requests/ChangePasswordInput.ts",
    "Interface/Requests/ChangePasswordRequest.ts",
    "Interface/Requests/ConfirmEmailChangeInput.ts",
    "Interface/Requests/ConfirmEmailChangeRequest.ts",
    "Interface/Requests/ForgotPasswordInput.ts",
    "Interface/Requests/ForgotPasswordRequest.ts",
    "Interface/Requests/ResetPasswordInput.ts",
    "Interface/Requests/ResetPasswordRequest.ts",
    "Interface/Requests/SignInInput.ts",
    "Interface/Requests/SignInRequest.ts",
    "Interface/Requests/SignUpInput.ts",
    "Interface/Requests/SignUpRequest.ts",
    "Interface/Requests/VerifyEmailInput.ts",
    "Interface/Requests/VerifyEmailRequest.ts",
    "Interface/Resources/EmailChangeOutcomeJson.ts",
    "Interface/Resources/PendingEmailChangeJson.ts",
    "Interface/Resources/PendingEmailChangeResource.ts",
    "Interface/Resources/VerificationCodeJson.ts",
    "Interface/Resources/VerificationCodeResource.ts",
    "Interface/Resources/VerificationSendJson.ts",
    "resources/components/NewPasswordForm.vue",
    "resources/pages/ForgotPassword.vue",
    "resources/pages/ResetPassword.vue",
    "resources/pages/SetPassword.vue",
    "resources/pages/SignUp.vue",
    "resources/pages/VerifyEmail.vue",
] as const;

/**
 * The template's kit files the example app may extend with its demos:
 * its mail classes and views name the showcase, its users table and
 * command have columns of their own, its controllers, resources,
 * routes, pages and module serve signing in as another user, magic
 * links and the admin page, which the template leaves out.
 */
const KIT_FILES_THAT_MAY_DIFFER = [
    "Application/Mail/ConfirmNewEmailMail.ts",
    "Application/Mail/EmailChangedNoticeMail.ts",
    "Application/Mail/SetYourPasswordMail.ts",
    "Application/Mail/VerifyEmailMail.ts",
    "Application/Mail/Views/ConfirmNewEmailMailView.ts",
    "Application/Mail/Views/EmailChangedNoticeMailView.ts",
    "Application/Mail/Views/ResetPasswordMailView.ts",
    "Application/Mail/Views/SetYourPasswordMailView.ts",
    "Application/Mail/Views/VerifyEmailMailView.ts",
    "Infrastructure/Persistence/Schema/UsersTable.ts",
    "Interface/Commands/InstallUsersCommand.ts",
    "Interface/Controllers/PasswordResetController.ts",
    "Interface/Controllers/SignInController.ts",
    "Interface/Controllers/UserController.ts",
    "Interface/Resources/AuthSetupJson.ts",
    "Interface/Resources/AuthSetupResource.ts",
    "Interface/Resources/CurrentUserJson.ts",
    "Interface/Resources/UserJson.ts",
    "Interface/Resources/UserResource.ts",
    "Interface/Routes/users.pages.ts",
    "Interface/Routes/users.routes.ts",
    "UsersModule.ts",
    "resources/pages/AuthSetupGuide.vue",
    "resources/pages/Profile.vue",
    "resources/pages/SignIn.vue",
    "resources/routes.ts",
] as const;

/** Every file under `directory`, of any kind, as a path relative to it. */
function filesUnder(directory: string, root: string = directory): readonly string[]
{
    return readdirSync(directory).flatMap((entry) =>
    {
        const fullPath = join(directory, entry);

        if (statSync(fullPath).isDirectory())
        {
            return filesUnder(fullPath, root);
        }

        return entry === ".DS_Store" ? [] : [relative(root, fullPath)];
    });
}

/** Every TypeScript file under `directory`, as a path relative to it. */
function typeScriptFilesUnder(directory: string, root: string = directory): readonly string[]
{
    return readdirSync(directory).flatMap((entry) =>
    {
        const fullPath = join(directory, entry);

        if (statSync(fullPath).isDirectory())
        {
            return typeScriptFilesUnder(fullPath, root);
        }

        return entry.endsWith(".ts") ? [relative(root, fullPath)] : [];
    });
}

describe("shipped shared base parity", () => {
    test.each([...SHARED_BASE_PATHS])("shared/%s is byte-identical in the template and the example-app — the base a new app extends cannot fork silently", (sharedBasePath) => {
        const [templateBase, exampleAppBase] = SHIPPED_SHARED_PATHS.map((sharedPath) => readShippedFile(`${sharedPath}${sharedBasePath}`));

        expect(exampleAppBase).toBe(templateBase);
    });

    test("every TypeScript file the template ships under shared/ is a base pinned above or named wiring — a new base joins the parity list", () => {
        // A base added to the template without a place in the list would
        // escape the parity check; so would one left behind by a rename.
        const templateFiles = typeScriptFilesUnder(resolveShippedPath(TEMPLATE_SHARED_PATH)).toSorted();

        expect(templateFiles).toEqual([...SHARED_BASE_PATHS, ...SHARED_WIRING_PATHS].toSorted());
    });

    test("both shipped repository bases extend the framework's own, forwarding every generic", () => {
        // The parity check alone would stay green if BOTH copies lost the
        // framework base together; this pins it surviving in each, with
        // the one import path it comes from.
        for (const sharedPath of SHIPPED_SHARED_PATHS)
        {
            const tableRepositoryBase = readShippedFile(`${sharedPath}Infrastructure/Persistence/TableRepository.ts`);
            const aggregateRepositoryBase = readShippedFile(`${sharedPath}Infrastructure/Persistence/AggregateRepository.ts`);

            expect(tableRepositoryBase).toContain("import { TableRepository as FrameworkTableRepository } from 'voltis/database';");
            expect(tableRepositoryBase).toContain("> extends FrameworkTableRepository<TableType, RowType>");
            expect(aggregateRepositoryBase).toContain("import { AggregateRepository as FrameworkAggregateRepository } from 'voltis/database';");
            expect(aggregateRepositoryBase).toContain("> extends FrameworkAggregateRepository<TableType, RootType, PartsType>");
        }
    });
});

describe("shipped schema directory parity", () => {
    test("both shipped trees keep shared/Infrastructure/Persistence/Schema/ present through an empty .gitkeep — the directory create:table targets exists before the first table is declared", () => {
        for (const sharedPath of SHIPPED_SHARED_PATHS)
        {
            const gitkeepPath = `${sharedPath}${SCHEMA_DIRECTORY_PATH}.gitkeep`;

            expect(existsSync(resolveShippedPath(gitkeepPath))).toBe(true);
            expect(readShippedFile(gitkeepPath)).toBe("");
        }
    });

    test("the template's Schema/ directory holds nothing but the .gitkeep placeholder — a scaffolded app starts with no table declared", () => {
        // The example-app's Schema/ may grow tables as the showcase
        // grows, so only the placeholder's presence is pinned there;
        // the template is the blueprint every new app is copied from,
        // and any declaration left in it would ship to every app.
        //
        // Finder writes a gitignored `.DS_Store` into any folder it
        // opens; it never ships, so it is not an entry this guard
        // counts.
        const shippedEntries = readdirSync(resolveShippedPath(`${TEMPLATE_SHARED_PATH}${SCHEMA_DIRECTORY_PATH}`))
            .filter((entry) => entry !== ".DS_Store");

        expect(shippedEntries).toEqual([".gitkeep"]);
    });
});

describe("shipped starter kit parity", () => {
    test.each([...KIT_FILES_KEPT_THE_SAME])("modules/Users/%s is byte-identical in the template and the example-app — the kit a new app starts from cannot fork from the one the showcase runs", (kitFilePath) => {
        const [templateFile, exampleAppFile] = [TEMPLATE_USERS_PATH, EXAMPLE_APP_USERS_PATH].map((usersPath) => readShippedFile(`${usersPath}${kitFilePath}`));

        expect(exampleAppFile).toBe(templateFile);
    });

    test("every file the template ships under modules/Users/ is kept the same or named as one that may differ — a new kit file joins a list", () => {
        const templateFiles = filesUnder(resolveShippedPath(TEMPLATE_USERS_PATH)).toSorted();

        expect(templateFiles).toEqual([...KIT_FILES_KEPT_THE_SAME, ...KIT_FILES_THAT_MAY_DIFFER].toSorted());
    });

    test("no file is in both lists, so a file named as one that may differ is never also pinned", () => {
        const keptTheSame: readonly string[] = KIT_FILES_KEPT_THE_SAME;

        expect(KIT_FILES_THAT_MAY_DIFFER.filter((kitFilePath) => keptTheSame.includes(kitFilePath))).toEqual([]);
    });
});
