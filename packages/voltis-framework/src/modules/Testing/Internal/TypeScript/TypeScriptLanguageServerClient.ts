import { join as joinPath } from "node:path";

import type { Subprocess } from "bun";

/**
 * TypeScript's language server, `tsserver`, run as an editor runs it,
 * for the tests, and the release tooling's checks, that pin what an
 * editor sees: which tsconfig it gives a file, where "go to definition"
 * leads from a place in a file, and the type errors it shows in a file.
 * A layout of tsconfig files that type-checks cleanly from the command
 * line can still hand an editor the wrong settings for a file, and only
 * the language server shows that.
 *
 * It runs the framework's own TypeScript with the Bun running the test,
 * and speaks the server's protocol over its standard streams: a request
 * is one JSON line, and each reply a `Content-Length` header and a JSON
 * body. Every request waits a bounded time for its reply, so a server
 * that stops answering fails the case rather than hanging the run.
 * `stop()` ends the server; a suite calls it in an `afterEach`.
 *
 * The server is started with `--canUseWatchEvents`, which tells it that
 * its client watches the files, so it opens no file watcher of its own.
 * Nothing here changes a file, so nothing needs watching, and the
 * watchers are what is slow: the server opens one per file of a
 * project, and Bun takes about ten milliseconds over each, which is
 * half a minute for an app whose project holds the framework's source.
 * The server asks its client to watch through events, which this client
 * passes over with every other message that is not a reply.
 */
export class TypeScriptLanguageServerClient
{
    public static readonly displayName: string = "TypeScriptLanguageServerClient";

    /** The longest one request waits for its reply, in milliseconds. */
    private static readonly REPLY_TIMEOUT_MS: number = 30_000;

    private static readonly HEADER_END: string = "\r\n\r\n";

    private readonly serverProcess: Subprocess<"pipe", "pipe", "ignore">;
    private readonly repliesAwaited: Map<number, (replyBody: unknown) => void> = new Map();
    private readonly readingReplies: Promise<void>;
    private lastSequence: number = 0;

    private constructor(serverProcess: Subprocess<"pipe", "pipe", "ignore">)
    {
        this.serverProcess = serverProcess;
        this.readingReplies = this.readReplies();
    }

    /** Start a language server whose working folder is `projectRoot`, as an editor opened on that folder starts one. */
    public static start(projectRoot: string): TypeScriptLanguageServerClient
    {
        const frameworkRoot = new URL("../../../../../", import.meta.url).pathname;
        const serverScript = joinPath(frameworkRoot, "node_modules", "typescript", "lib", "tsserver.js");

        const serverArguments = ["--disableAutomaticTypingAcquisition", "--canUseWatchEvents"];

        return new TypeScriptLanguageServerClient(Bun.spawn([process.execPath, serverScript, ...serverArguments], {
            cwd: projectRoot,
            stdin: "pipe",
            stdout: "pipe",
            stderr: "ignore",
        }));
    }

    /**
     * The tsconfig the server gives the file at `absoluteFile` once it is
     * opened, as an absolute path, or `null` when the file belongs to no
     * configured project and the server infers one.
     */
    public async configFileFor(absoluteFile: string): Promise<string | null>
    {
        await this.request("open", { file: absoluteFile });

        const projectInfo = await this.request("projectInfo", { file: absoluteFile, needFileNameList: false }) as {
            readonly configFileName?: string;
        };
        const configFileName = projectInfo.configFileName;

        return configFileName === undefined || configFileName.endsWith(".json") === false ? null : configFileName;
    }

    /**
     * Where "go to definition" leads from a place in the file at
     * `absoluteFile`, as an editor asks: the absolute path of each file a
     * definition is in, and none when the server finds no definition.
     * `line` and `column` count from 1, as an editor shows them.
     */
    public async definitionFilesAt(absoluteFile: string, line: number, column: number): Promise<readonly string[]>
    {
        await this.request("open", { file: absoluteFile });

        const definitions = await this.request("definition", { file: absoluteFile, line: line, offset: column }) as
            | readonly { readonly file: string }[]
            | undefined;

        return (definitions ?? []).map((definition) => definition.file);
    }

    /**
     * The type errors the server reports in the file at `absoluteFile`
     * once it is opened, as an editor underlines them: each as its code
     * and its message.
     */
    public async typeErrorsIn(absoluteFile: string): Promise<readonly string[]>
    {
        await this.request("open", { file: absoluteFile });

        const diagnostics = await this.request("semanticDiagnosticsSync", { file: absoluteFile }) as
            | readonly { readonly category: string; readonly code: number; readonly text: string }[]
            | undefined;

        return (diagnostics ?? [])
            .filter((diagnostic) => diagnostic.category === "error")
            .map((diagnostic) => `TS${diagnostic.code}: ${diagnostic.text}`);
    }

    /** End the server and wait for it to exit. */
    public async stop(): Promise<void>
    {
        this.serverProcess.stdin.end();
        this.serverProcess.kill();
        await this.serverProcess.exited;
        await this.readingReplies;
    }

    private async request(command: string, requestArguments: Readonly<Record<string, unknown>>): Promise<unknown>
    {
        this.lastSequence += 1;

        const sequence = this.lastSequence;
        const reply = new Promise<unknown>((resolveReply, rejectReply) =>
        {
            const replyTimer = setTimeout(() =>
            {
                this.repliesAwaited.delete(sequence);
                rejectReply(new Error(`The language server did not answer '${command}' within ${TypeScriptLanguageServerClient.REPLY_TIMEOUT_MS} ms.`));
            }, TypeScriptLanguageServerClient.REPLY_TIMEOUT_MS);

            this.repliesAwaited.set(sequence, (replyBody) =>
            {
                clearTimeout(replyTimer);
                resolveReply(replyBody);
            });
        });

        this.serverProcess.stdin.write(`${JSON.stringify({ seq: sequence, type: "request", command: command, arguments: requestArguments })}\n`);
        this.serverProcess.stdin.flush();

        return await reply;
    }

    /** Read the server's messages for as long as it runs, handing each reply to the request that waits for it. */
    private async readReplies(): Promise<void>
    {
        const decoder = new TextDecoder("utf-8");
        let unreadBytes: Uint8Array = new Uint8Array(0);

        for await (const chunk of this.serverProcess.stdout)
        {
            unreadBytes = TypeScriptLanguageServerClient.joinBytes(unreadBytes, chunk);

            let message = TypeScriptLanguageServerClient.nextMessage(unreadBytes, decoder);

            while (message !== null)
            {
                unreadBytes = unreadBytes.slice(message.byteLength);
                this.deliverReply(message.body);
                message = TypeScriptLanguageServerClient.nextMessage(unreadBytes, decoder);
            }
        }
    }

    private deliverReply(messageBody: string): void
    {
        const message = JSON.parse(messageBody) as { readonly type: string; readonly request_seq?: number; readonly body?: unknown };

        if (message.type !== "response" || message.request_seq === undefined)
        {
            return;
        }

        this.repliesAwaited.get(message.request_seq)?.(message.body);
        this.repliesAwaited.delete(message.request_seq);
    }

    /** The first whole message in `bytes`, with how many bytes it takes, or `null` when the bytes do not yet hold one. */
    private static nextMessage(bytes: Uint8Array, decoder: TextDecoder): { readonly body: string; readonly byteLength: number } | null
    {
        const text = decoder.decode(bytes);
        const headerEnd = text.indexOf(TypeScriptLanguageServerClient.HEADER_END);

        if (headerEnd === -1)
        {
            return null;
        }

        const bodyLength = Number(/Content-Length: (\d+)/u.exec(text.slice(0, headerEnd))?.[1] ?? "0");

        // The header is ASCII, so its characters and its bytes count alike.
        const bodyStart = headerEnd + TypeScriptLanguageServerClient.HEADER_END.length;

        if (bytes.byteLength < bodyStart + bodyLength)
        {
            return null;
        }

        return { body: decoder.decode(bytes.slice(bodyStart, bodyStart + bodyLength)), byteLength: bodyStart + bodyLength };
    }

    private static joinBytes(first: Uint8Array, second: Uint8Array): Uint8Array
    {
        const joined = new Uint8Array(first.byteLength + second.byteLength);

        joined.set(first, 0);
        joined.set(second, first.byteLength);

        return joined;
    }
}
