import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { posix as posixPath } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/**
 * Drift guard over the Users module of both shipped apps, read as text:
 * several of the kit's security rules live in how its routes,
 * controllers and pages are written, not in framework code. Every route
 * whose controller uses a link's token is a `POST`, and the page a link
 * opens posts the token only from a function its button or form calls,
 * so a mail scanner that opens a link, even one that runs the page's
 * scripts, does nothing. A first-password link is mailed only from an
 * admin's route. A typed verification code is checked only for the user
 * signed in on the request, on a route that needs one. A new user is
 * made from the fields a validated request answered, never from the raw
 * body. And the set-up route, which names tables, columns and commands,
 * is registered only outside production. The controllers are read too,
 * so a route is found by what its action calls, not by a list kept
 * here, and the pages' scripts are parsed with the TypeScript compiler,
 * so where a post sits is read from the syntax tree, not its layout.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

const SHIPPED_APPS = [
    ["the template", "packages/create-voltis/template"],
    ["the example app", "apps/example-app"],
] as const;

/** The calls that use a link's token, the one thing a mailed link carries. */
const TOKEN_USING_CALLS: readonly RegExp[] = [
    /\bPasswords\.reset\(/u,
    /\bpasswords\(\)\.reset\(/u,
    /\.authenticateWithMagicLink\(/u,
    /\bMagicLinks\.useLink\(/u,
];

/** A call that mails a first-password link, which only the app's own code may ask for. */
const FIRST_PASSWORD_LINK_CALL = /\b(?:Passwords|passwords\(\))\.sendFirstPasswordLink\(/gu;

/** A call that checks a typed verification code against the codes of the user it is given. */
const CODE_CHECKING_CALL = /\b(?:EmailVerification|emailVerification\(\))\.verify\(/gu;

/** A call that makes a user from the input it is given. */
const USER_CREATING_CALL = /\b(?:Auth|auth\(\))\.createUser\(/gu;

/** The pages a mailed link opens, as the page-path file names them. */
const LINK_PAGES: readonly string[] = ["usersPages.resetPassword", "usersPages.setPassword", "usersPages.magicLink"];

/**
 * A `router.group(...)` block written as the shipped routes files write
 * one, closing at the four-space indent: its options, and its body.
 */
const ROUTE_GROUP = /\brouter\.group\(\{([^}]*)\},\s*\(group\)\s*=>\s*\{\n([\s\S]*?)\n {4}\}\);/gu;

/** A binding in a page's template that runs its value when the visitor clicks a button or submits a form; its group holds the value. */
const CLICK_OR_SUBMIT_BINDING = /(?:@|v-on:)(?:click|submit)(?:\.[\w-]+)*="([^"]*)"/gu;

/** One route a routes file registers, as written on its first line. */
type WrittenRoute = {
    readonly method: string;
    readonly path: string;
    readonly action: string;
};

/** A route as written, with the middleware of the group it is registered in: none for a route outside every group. */
type GroupedRoute = {
    readonly route: WrittenRoute;
    readonly groupMiddleware: readonly string[];
};

/**
 * One public method of a controller in the app's Users module, as
 * `Controller.action`, with the text of the file from its name to the
 * next public method.
 */
type ControllerAction = {
    readonly name: string;
    readonly text: string;
};

/** A post of a link's token found at the top level of a page's script, where it runs as the page opens. */
type TokenPostAtTopLevel = {
    readonly file: string;
    readonly path: string;
    readonly sitsIn: "top-level-statement";
    readonly statement: string;
};

/**
 * A post of a link's token found inside a function the script declares,
 * with how many times that function is named: in the script, leaving
 * out its own declaration; in the whole template; and in the template's
 * click and submit bindings alone.
 */
type TokenPostInHandler = {
    readonly file: string;
    readonly path: string;
    readonly sitsIn: "handler";
    readonly handlerName: string;
    readonly scriptReferences: number;
    readonly templateReferences: number;
    readonly clickOrSubmitReferences: number;
};

type TokenPost = TokenPostAtTopLevel | TokenPostInHandler;

/** A single-file component's scripts, joined, and its template, read as text. */
type VueFileParts = {
    readonly script: string;
    readonly template: string;
};

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

function routesTextOf(applicationPath: string): string
{
    return readShippedFile(`${applicationPath}/modules/Users/Interface/Routes/users.routes.ts`);
}

/** Every route the file registers on the router or a group, with a controller action as its handler. */
function writtenRoutesOf(routesText: string): readonly WrittenRoute[]
{
    return [...routesText.matchAll(/\b(?:router|group)\.(get|post|put|patch|delete|options|any|match)\(\s*([^,]+),\s*(\w+\.\w+)\s*\)/gu)]
        .map((match) => ({ method: match[1] as string, path: (match[2] as string).trim(), action: match[3] as string }));
}

/**
 * Every route the file registers, each with the middleware its group
 * names. A route in a group written any other way is read as outside
 * every group, with no middleware, so a case that needs a group's
 * middleware fails rather than passes on it.
 */
function groupedRoutesOf(routesText: string): readonly GroupedRoute[]
{
    const routesInGroups = [...routesText.matchAll(ROUTE_GROUP)].flatMap((group) =>
    {
        const groupMiddleware = (/middleware:\s*\[([^\]]*)\]/u.exec(group[1] as string)?.[1] ?? "")
            .split(",")
            .map((middlewareName) => middlewareName.trim())
            .filter((middlewareName) => middlewareName !== "");

        return writtenRoutesOf(group[2] as string).map((route) => ({ route, groupMiddleware }));
    });
    const routesOutsideGroups = writtenRoutesOf(routesText.replace(ROUTE_GROUP, "")).map((route) => ({ route, groupMiddleware: [] }));

    return [...routesInGroups, ...routesOutsideGroups];
}

/** Every route of the app's users routes file whose action is one of those named, with its group's middleware. */
function routesToActionsOf(applicationPath: string, actionNames: readonly string[]): readonly GroupedRoute[]
{
    return groupedRoutesOf(routesTextOf(applicationPath)).filter((grouped) => actionNames.includes(grouped.route.action));
}

/** The actions the routes reach, each named once, sorted. */
function actionsReachedBy(routes: readonly GroupedRoute[]): readonly string[]
{
    return [...new Set(routes.map((grouped) => grouped.route.action))].sort();
}

/** Every controller action of the app's Users module, read by splitting each controller file at its public methods. */
function controllerActionsOf(applicationPath: string): readonly ControllerAction[]
{
    const controllersPath = `${applicationPath}/modules/Users/Interface/Controllers`;
    const controllerFiles = readdirSync(fileURLToPath(new URL(controllersPath, repositoryRoot))).filter((fileName) => fileName.endsWith(".ts"));

    return controllerFiles.flatMap((fileName) =>
    {
        const controllerName = fileName.slice(0, -".ts".length);
        const methodChunks = readShippedFile(`${controllersPath}/${fileName}`).split(/\n {4}public (?:async )?(?=\w+\()/u).slice(1);

        return methodChunks.map((chunk) => ({
            name: `${controllerName}.${(/^(\w+)\(/u.exec(chunk) as RegExpExecArray)[1] as string}`,
            text: chunk,
        }));
    });
}

/** Every controller action of the app's Users module whose body makes a call that uses a link's token, as `Controller.action`. */
function tokenUsingActionsOf(applicationPath: string): readonly string[]
{
    return controllerActionsOf(applicationPath)
        .filter((action) => TOKEN_USING_CALLS.some((call) => call.test(action.text)))
        .map((action) => action.name);
}

/** Every controller action of the app's Users module whose body makes the call the pattern finds. */
function actionsMakingCallOf(applicationPath: string, call: RegExp): readonly ControllerAction[]
{
    return controllerActionsOf(applicationPath).filter((action) => [...action.text.matchAll(call)].length > 0);
}

/** For each call the pattern finds in a text, the rest of the text from just after the call's opening bracket, which starts with its arguments. */
function argumentTextsOf(text: string, call: RegExp): readonly string[]
{
    return [...text.matchAll(call)].map((match) => text.slice(match.index + match[0].length));
}

function firstLineOf(text: string): string
{
    return (text.split("\n")[0] as string).trim();
}

/**
 * What each call that makes a user is given that is not a field of the
 * value the action's validated request answered, as
 * `Controller.action: <the text>`: an argument that is not an object
 * literal, a spread, or a property whose value is anything but
 * `<validated value>.<field>`. An action that validates no request has
 * no fields to name, so each of its calls is listed whole. Empty for an
 * action whose every call is made from validated fields alone.
 */
function userInputNotFromValidatedFieldsOf(action: ControllerAction): readonly string[]
{
    const validatedValueName = /\bconst (\w+) = await context\.request\.validate\(/u.exec(action.text)?.[1];

    return argumentTextsOf(action.text, USER_CREATING_CALL).flatMap((argumentText) =>
    {
        const objectLiteral = /^\s*\{([^{}]*)\}\s*[,)]/u.exec(argumentText);

        if (validatedValueName === undefined || objectLiteral === null)
        {
            return [`${action.name}: ${firstLineOf(argumentText)}`];
        }

        const validatedField = new RegExp(`^\\w+:\\s*${validatedValueName}\\.\\w+$`, "u");

        return (objectLiteral[1] as string).split(",")
            .map((property) => property.trim())
            .filter((property) => property !== "" && validatedField.test(property) === false)
            .map((property) => `${action.name}: ${property}`);
    });
}

/** The repository path of the file an import names: an `@modules/` or `@shared/` alias, or a path relative to the importing file. */
function importedFileOf(applicationPath: string, importingFile: string, specifier: string): string
{
    if (specifier.startsWith("@modules/"))
    {
        return `${applicationPath}/modules/${specifier.slice("@modules/".length)}`;
    }
    else if (specifier.startsWith("@shared/"))
    {
        return `${applicationPath}/shared/${specifier.slice("@shared/".length)}`;
    }

    return posixPath.join(posixPath.dirname(importingFile), specifier);
}

function vueFilePartsOf(text: string): VueFileParts
{
    const scripts = [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gu)].map((match) => match[1] as string);
    const templateStart = text.indexOf("<template>");
    const template = templateStart === -1 ? "" : text.slice(templateStart, text.lastIndexOf("</template>"));

    return { script: scripts.join("\n"), template };
}

/** The Vue files of the pages a mailed link opens, as the module's Vue route list loads them. */
function linkPageFilesOf(applicationPath: string): readonly string[]
{
    const pageRoutesFile = `${applicationPath}/modules/Users/resources/routes.ts`;

    return [...readShippedFile(pageRoutesFile).matchAll(/path:\s*(usersPages\.\w+),[\s\S]*?component:\s*\(\)\s*=>\s*import\('([^']+)'\)/gu)]
        .filter((match) => LINK_PAGES.includes(match[1] as string))
        .map((match) => importedFileOf(applicationPath, pageRoutesFile, match[2] as string));
}

/** The link pages and every Vue component they use, directly or through another component, sorted. */
function linkPageFilesAndComponentsOf(applicationPath: string): readonly string[]
{
    const reachedFiles = new Set<string>();
    const filesToRead = [...linkPageFilesOf(applicationPath)];

    for (let file = filesToRead.pop(); file !== undefined; file = filesToRead.pop())
    {
        if (reachedFiles.has(file))
        {
            continue;
        }

        reachedFiles.add(file);

        for (const componentImport of vueFilePartsOf(readShippedFile(file)).script.matchAll(/^import \w+ from '([^']+\.vue)';$/gmu))
        {
            filesToRead.push(importedFileOf(applicationPath, file, componentImport[1] as string));
        }
    }

    return [...reachedFiles].sort();
}

/** The path of every route to an action that uses a link's token, as its string literal holds it, each named once. */
function tokenRoutePathsOf(applicationPath: string): readonly string[]
{
    const tokenUsingActions = tokenUsingActionsOf(applicationPath);
    const writtenPaths = writtenRoutesOf(routesTextOf(applicationPath))
        .filter((route) => tokenUsingActions.includes(route.action))
        .map((route) => /^(['"])(.*)\1$/u.exec(route.path)?.[2] ?? route.path);

    return [...new Set(writtenPaths)].sort();
}

/** Every node under a root that the predicate accepts, in source order. */
function nodesUnder<NodeType extends ts.Node>(root: ts.Node, accepts: (node: ts.Node) => node is NodeType): readonly NodeType[]
{
    const acceptedNodes: NodeType[] = [];

    function visitNode(node: ts.Node): void
    {
        if (accepts(node))
        {
            acceptedNodes.push(node);
        }

        ts.forEachChild(node, visitNode);
    }

    ts.forEachChild(root, visitNode);

    return acceptedNodes;
}

/** The statement of the script, written at its top level, that holds the node. */
function topLevelStatementOf(node: ts.Node): ts.Node
{
    let enclosingNode = node;

    while (ts.isSourceFile(enclosingNode.parent) === false)
    {
        enclosingNode = enclosingNode.parent;
    }

    return enclosingNode;
}

/**
 * The name of the function a top-level statement declares, written as
 * `function name()` or `const name = () =>`, or null when the statement
 * declares no function: it is code that runs as the script runs, such as
 * a call to a hook.
 */
function functionNameDeclaredBy(statement: ts.Node): ts.Identifier | null
{
    if (ts.isFunctionDeclaration(statement))
    {
        return statement.name ?? null;
    }
    else if (ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1)
    {
        const declaration = statement.declarationList.declarations[0] as ts.VariableDeclaration;
        const declaresFunction = declaration.initializer !== undefined
            && (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer));

        return declaresFunction && ts.isIdentifier(declaration.name) ? declaration.name : null;
    }

    return null;
}

/** Whether an identifier names a property, `object.name` or `{ name: value }`, rather than the binding of that name. */
function namesAProperty(identifier: ts.Identifier): boolean
{
    const parent = identifier.parent;

    return (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent)) && parent.name === identifier;
}

/** How many times a template's text names a binding of the script. A name written after a dot is a property, so it is not counted. */
function templateReferencesTo(templateText: string, bindingName: string): number
{
    return [...templateText.matchAll(new RegExp(`(?<![\\w.$])${bindingName.replaceAll("$", "\\$")}(?![\\w$])`, "gu"))].length;
}

/** Where one post of a link's token sits in a page's script, and, when it sits in a function, every place that function is named. */
function tokenPostOf(file: string, literal: ts.StringLiteralLike, script: ts.SourceFile, template: string): TokenPost
{
    const statement = topLevelStatementOf(literal);
    const handlerName = functionNameDeclaredBy(statement);

    if (handlerName === null)
    {
        return { file, path: literal.text, sitsIn: "top-level-statement", statement: firstLineOf(statement.getText()) };
    }

    const scriptReferences = nodesUnder(script, ts.isIdentifier)
        .filter((identifier) => identifier.text === handlerName.text && identifier !== handlerName && namesAProperty(identifier) === false);
    const clickOrSubmitReferences = [...template.matchAll(CLICK_OR_SUBMIT_BINDING)]
        .reduce((referenceCount, binding) => referenceCount + templateReferencesTo(binding[1] as string, handlerName.text), 0);

    return {
        file,
        path: literal.text,
        sitsIn: "handler",
        handlerName: handlerName.text,
        scriptReferences: scriptReferences.length,
        templateReferences: templateReferencesTo(template, handlerName.text),
        clickOrSubmitReferences,
    };
}

/**
 * Every string literal in the scripts of the link pages and their
 * components that is the path of a route using a link's token: the
 * place each page posts the token from.
 */
function tokenPostsOf(applicationPath: string): readonly TokenPost[]
{
    const tokenRoutePaths = tokenRoutePathsOf(applicationPath);

    return linkPageFilesAndComponentsOf(applicationPath).flatMap((file) =>
    {
        const parts = vueFilePartsOf(readShippedFile(file));
        const script = ts.createSourceFile(file, parts.script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

        return nodesUnder(script, ts.isStringLiteralLike)
            .filter((literal) => tokenRoutePaths.includes(literal.text))
            .map((literal) => tokenPostOf(file, literal, script, parts.template));
    });
}

function isPostInHandler(post: TokenPost): post is TokenPostInHandler
{
    return post.sitsIn === "handler";
}

describe("the shipped kit's routes — a link does nothing by being opened", () =>
{
    test.each(SHIPPED_APPS)("%s has controller actions that use a link's token, so the cases below check routes and not an empty list", (_label, applicationPath) =>
    {
        expect(tokenUsingActionsOf(applicationPath)).toContain("PasswordResetController.reset");
    });

    test("the example app's magic link sign-in is found among them, by the call its action makes", () =>
    {
        expect(tokenUsingActionsOf(SHIPPED_APPS[1][1])).toContain("MagicLinkController.signIn");
    });

    test.each(SHIPPED_APPS)("in %s, every route to an action that uses a link's token is a POST", (_label, applicationPath) =>
    {
        const tokenUsingActions = tokenUsingActionsOf(applicationPath);
        const routesToThem = writtenRoutesOf(routesTextOf(applicationPath)).filter((route) => tokenUsingActions.includes(route.action));

        expect(routesToThem.length).toBe(tokenUsingActions.length);
        expect(routesToThem.filter((route) => route.method !== "post")).toEqual([]);
    });

    test.each(SHIPPED_APPS)("in %s, the page a link opens is a GET that only answers with the app's shell", (_label, applicationPath) =>
    {
        const pageRoutes = writtenRoutesOf(routesTextOf(applicationPath))
            .filter((route) => LINK_PAGES.includes(route.path));

        expect(pageRoutes.length).toBeGreaterThanOrEqual(2);
        expect(pageRoutes.filter((route) => route.method !== "get" || route.action !== "AppShellController.show")).toEqual([]);
    });
});

describe("the shipped kit's link pages — the token is posted only when the visitor presses the page's button", () =>
{
    test.each(SHIPPED_APPS)("%s's link pages post to every route that uses a link's token, so the cases below read those posts and not an empty list", (_label, applicationPath) =>
    {
        const postedPaths = [...new Set(tokenPostsOf(applicationPath).map((post) => post.path))].sort();

        expect(linkPageFilesOf(applicationPath).length).toBeGreaterThanOrEqual(2);
        expect(postedPaths).toEqual([...tokenRoutePathsOf(applicationPath)]);
    });

    test.each(SHIPPED_APPS)("in %s, a link page posts the token from inside a function, never from its script's top level or a hook such as onMounted, which run as the page opens", (_label, applicationPath) =>
    {
        expect(tokenPostsOf(applicationPath).filter((post) => post.sitsIn !== "handler")).toEqual([]);
    });

    test.each(SHIPPED_APPS)("in %s, the function that posts the token is called only by a click or a submit in the page's template, and from nowhere in its script", (_label, applicationPath) =>
    {
        const postsCalledOtherwise = tokenPostsOf(applicationPath)
            .filter(isPostInHandler)
            .filter((post) => post.scriptReferences !== 0 || post.clickOrSubmitReferences === 0 || post.clickOrSubmitReferences !== post.templateReferences);

        expect(postsCalledOtherwise).toEqual([]);
    });
});

describe("the shipped kit's routes — a first-password link is mailed from an admin's route only", () =>
{
    test("the example app's admin action that makes an account is found among the actions that mail a first-password link, by the call it makes", () =>
    {
        const linkMailingActions = actionsMakingCallOf(SHIPPED_APPS[1][1], FIRST_PASSWORD_LINK_CALL).map((action) => action.name);

        expect(linkMailingActions).toContain("AdminUsersController.create");
    });

    test("in the template, no route reaches an action that mails a first-password link, so no visitor's form can ask for one", () =>
    {
        const applicationPath = SHIPPED_APPS[0][1];
        const linkMailingActions = actionsMakingCallOf(applicationPath, FIRST_PASSWORD_LINK_CALL).map((action) => action.name);

        expect(routesToActionsOf(applicationPath, linkMailingActions)).toEqual([]);
    });

    test("in the example app, every route to an action that mails a first-password link is in a group holding HttpGroup.Auth and RequireAdminMiddleware, so only a signed-in admin can ask for one", () =>
    {
        const applicationPath = SHIPPED_APPS[1][1];
        const linkMailingActions = actionsMakingCallOf(applicationPath, FIRST_PASSWORD_LINK_CALL).map((action) => action.name);
        const routesToThem = routesToActionsOf(applicationPath, linkMailingActions);

        expect(actionsReachedBy(routesToThem)).toEqual([...linkMailingActions].sort());
        expect(routesToThem.filter((grouped) =>
            grouped.groupMiddleware.includes("HttpGroup.Auth") === false || grouped.groupMiddleware.includes("RequireAdminMiddleware") === false)).toEqual([]);
    });
});

describe("the shipped kit's routes — a verification code is checked for the user signed in on the request", () =>
{
    test.each(SHIPPED_APPS)("%s has an action that checks a typed verification code, so the cases below check it and not an empty list", (_label, applicationPath) =>
    {
        const codeCheckingActions = actionsMakingCallOf(applicationPath, CODE_CHECKING_CALL).map((action) => action.name);

        expect(codeCheckingActions).toContain("EmailVerificationController.verify");
    });

    test.each(SHIPPED_APPS)("in %s, every action that checks a typed verification code passes context.auth.userOrFail() as the account it is checked for, never a user the request names", (_label, applicationPath) =>
    {
        const accountsGiven = actionsMakingCallOf(applicationPath, CODE_CHECKING_CALL)
            .flatMap((action) => argumentTextsOf(action.text, CODE_CHECKING_CALL))
            .map((argumentText) => (argumentText.split(",")[0] as string).trim());

        expect(accountsGiven.length).toBeGreaterThan(0);
        expect(accountsGiven.filter((accountGiven) => accountGiven !== "context.auth.userOrFail()")).toEqual([]);
    });

    test.each(SHIPPED_APPS)("in %s, every route to an action that checks a typed verification code is in a group holding HttpGroup.Auth, so a visitor who is not signed in is refused before any code is read", (_label, applicationPath) =>
    {
        const codeCheckingActions = actionsMakingCallOf(applicationPath, CODE_CHECKING_CALL).map((action) => action.name);
        const routesToThem = routesToActionsOf(applicationPath, codeCheckingActions);

        expect(actionsReachedBy(routesToThem)).toEqual([...codeCheckingActions].sort());
        expect(routesToThem.filter((grouped) => grouped.groupMiddleware.includes("HttpGroup.Auth") === false)).toEqual([]);
    });
});

describe("the shipped kit's controllers — a new user is made from the validated request's fields", () =>
{
    test.each(SHIPPED_APPS)("%s has an action that makes a user, so the case below checks a call and not an empty list", (_label, applicationPath) =>
    {
        const userCreatingActions = actionsMakingCallOf(applicationPath, USER_CREATING_CALL).map((action) => action.name);

        expect(userCreatingActions).toContain("SignInController.signUp");
    });

    test.each(SHIPPED_APPS)("in %s, every call that makes a user is given an object literal naming fields of the request's validated value, never a spread or the raw body, so a form cannot fill a column the action did not name", (_label, applicationPath) =>
    {
        const inputNotFromValidatedFields = actionsMakingCallOf(applicationPath, USER_CREATING_CALL).flatMap(userInputNotFromValidatedFieldsOf);

        expect(inputNotFromValidatedFields).toEqual([]);
    });
});

describe("the shipped kit's routes — the set-up route outside production only", () =>
{
    test.each(SHIPPED_APPS)("in %s, the set-up route is registered once, inside the block that runs only outside production", (_label, applicationPath) =>
    {
        const routesText = routesTextOf(applicationPath);
        const guardedBlock = /if \(config\.getOrFail<string>\('app\.environment'\) !== ApplicationEnvironment\.PRODUCTION\)\n {4}\{\n([\s\S]*?)\n {4}\}/u.exec(routesText);

        expect(guardedBlock?.[1]).toContain("router.get('/data/users/setup', UserController.setup)");
        expect(writtenRoutesOf(routesText).filter((route) => route.action === "UserController.setup")).toHaveLength(1);
    });

    test.each(SHIPPED_APPS)("in %s, the block holds the set-up route and no other route", (_label, applicationPath) =>
    {
        const routesText = routesTextOf(applicationPath);
        const guardedBlock = /!== ApplicationEnvironment\.PRODUCTION\)\n {4}\{\n([\s\S]*?)\n {4}\}/u.exec(routesText)?.[1] ?? "";

        expect(writtenRoutesOf(guardedBlock).map((route) => route.action)).toEqual(["UserController.setup"]);
    });
});
