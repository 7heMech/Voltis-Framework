import { describe, expect, test } from "bun:test";

import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { EmptyJsonResponseError } from "@voltis/modules/Http/Errors/EmptyJsonResponseError";
import { ResponseCycleError } from "@voltis/modules/Http/Errors/ResponseCycleError";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { EmptyJsonValueKind } from "@voltis/modules/Http/Json/Types/EmptyJsonValueKind";
import { Resource } from "@voltis/modules/Http/Resources/Resource";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { RedactionSentinels } from "@voltis/modules/Testing/Internal/Assertions/RedactionSentinels";

/**
 * What `response.json()` refuses, and what a refusal leaves behind. A
 * value with no JSON form is refused before the status, body or headers
 * change: a cycle with `ResponseCycleError`, naming its path, and a
 * value `JSON.stringify` writes as nothing with `EmptyJsonResponseError`,
 * rather than an empty body declared as JSON. Every other failure of the
 * serialisation reaches the caller exactly as it was raised.
 */

type Node = Record<string, unknown>;

type Post = { readonly id: number; readonly title: string; author?: Author };
type Author = { readonly name: string; posts: Post[] };

/** A post and its author, loaded as the ORM shares them: the author's posts include the post. */
function loadedPostWithAuthor(): Post
{
    const post: Post = { id: 1, title: "Hello" };
    const author: Author = { name: "Ada", posts: [post] };
    post.author = author;
    return post;
}

class PostResource extends Resource<Post>
{
    public toJson(post: Post)
    {
        return { id: post.id, title: post.title, author: post.author === undefined ? null : { name: post.author.name } };
    }
}

type StoredDocument = { readonly title: string; readonly meta: Readonly<Record<string, unknown>> };

/**
 * A resource spreading a stored document into its output, as one shaping
 * a row's jsonb cell would.
 */
class DocumentResource extends Resource<StoredDocument>
{
    public toJson(document: StoredDocument)
    {
        return { title: document.title, ...document.meta };
    }
}

/** A response already holding a body, a status and headers, so a refusal can be shown to leave them. */
function respondedResponse(): HttpResponse
{
    return new HttpResponse().text("earlier body", HttpStatus.ACCEPTED).setHeader("X-Kept", "yes");
}

/** The status, body and headers a response holds, for comparing before and after a refusal. */
function stateOf(response: HttpResponse): { readonly status: number; readonly body: unknown; readonly headers: [string, string][] }
{
    return { status: response.status, body: response.body, headers: [...response.headers.entries()] };
}

describe("HttpResponse.json()", () => {
    describe("a value that refers back to itself", () => {
        test("throws ResponseCycleError naming the path that closes the cycle and the value it refers to, with the serialisation's TypeError as its cause", () => {
            const refusal = FailureCapture.thrown(() => new HttpResponse().json({ posts: [loadedPostWithAuthor()] }), ResponseCycleError);

            expect(refusal.path).toBe("$.posts[0].author.posts[0]");
            expect(refusal.referencedPath).toBe("$.posts[0]");
            expect(refusal.code).toBe("http-response-cycle");
            expect(refusal.cause).toBeInstanceOf(TypeError);
            expect(refusal.message).toContain("$.posts[0].author.posts[0] refers back to $.posts[0]");
            expect(refusal.message).toContain("Shape the response with a Resource");
        });

        test("names no value, in its message or its fields: planted values beside the cycle never surface", () => {
            const sentinels = new RedactionSentinels();
            const post = loadedPostWithAuthor() as Post & Node;
            post["token"] = sentinels.plant("token");
            post["tags"] = [sentinels.plant("tag")];

            const refusal = FailureCapture.thrown(() => new HttpResponse().json({ secret: sentinels.plant("secret"), post }), ResponseCycleError);

            sentinels.assertAbsentFromError(refusal);
        });

        test("leaves the response's status, body and headers as they were", () => {
            const response = respondedResponse();
            const before = stateOf(response);

            FailureCapture.thrown(() => response.json(loadedPostWithAuthor()), ResponseCycleError);

            expect(stateOf(response)).toEqual(before);
        });

        test("the fix the message names works: a resource builds a fresh object, which serialises", () => {
            const response = new HttpResponse().json(PostResource.make(loadedPostWithAuthor()));

            expect(JSON.parse(String(response.body))).toEqual({ id: 1, title: "Hello", author: { name: "Ada" } });
        });
    });

    describe("a failure that is no cycle reaches the caller as it was raised", () => {
        test("a BigInt alone: its TypeError, not wrapped", () => {
            const refusal = FailureCapture.thrown(() => new HttpResponse().json({ total: 10n }), TypeError);

            expect(refusal).not.toBeInstanceOf(ResponseCycleError);
            expect(refusal.cause).toBeUndefined();
        });

        test("a BigInt met before a cycle: the BigInt's TypeError, since that is what the serialisation refused", () => {
            const value: Node = { total: 10n };
            value["self"] = value;

            const refusal = FailureCapture.thrown(() => new HttpResponse().json(value), TypeError);

            expect(refusal).not.toBeInstanceOf(ResponseCycleError);
        });

        test("a cycle met before a BigInt: ResponseCycleError, keeping the serialisation's TypeError as its cause", () => {
            const value: Node = {};
            value["self"] = value;
            value["total"] = 10n;

            const refusal = FailureCapture.thrown(() => new HttpResponse().json(value), ResponseCycleError);

            expect(refusal.path).toBe("$.self");
            expect(refusal.cause).toBeInstanceOf(TypeError);
        });

        test("a toJSON() that throws a TypeError: the very error the serialisation met, though the search for a cycle ran it again", () => {
            const raised: TypeError[] = [];
            const value = {
                shaped: {
                    toJSON: function(): never
                    {
                        const failure = new TypeError(`toJSON failure ${raised.length + 1}`);
                        raised.push(failure);
                        throw failure;
                    },
                },
            };

            const refusal = FailureCapture.thrown(() => new HttpResponse().json(value), TypeError);

            expect(raised).toHaveLength(2);
            expect(refusal).toBe(raised[0]);
        });

        test("a failure that is no TypeError is rethrown without searching for a cycle", () => {
            let toJsonCalls = 0;
            const failure = new RangeError("toJSON out of range");
            const value = {
                shaped: {
                    toJSON: function(): never
                    {
                        toJsonCalls += 1;
                        throw failure;
                    },
                },
            };

            expect(FailureCapture.thrown(() => new HttpResponse().json(value), RangeError)).toBe(failure);
            expect(toJsonCalls).toBe(1);
        });

        test("a refusal of either kind leaves the response as it was", () => {
            const response = respondedResponse();
            const before = stateOf(response);

            FailureCapture.thrown(() => response.json({ total: 10n }), TypeError);

            expect(stateOf(response)).toEqual(before);
        });
    });

    describe("a value JSON.stringify writes as nothing", () => {
        test.each([
            ["undefined", undefined, "undefined"],
            ["a function", function loadUser(): void {}, "function"],
            ["a symbol", Symbol("user"), "symbol"],
            ["a value whose toJSON() returns undefined", { toJSON: (): undefined => undefined }, "to-json-result"],
            ["a value whose toJSON() returns a function", { toJSON: (): (() => number) => () => 1 }, "to-json-result"],
        ] as const)("%s throws EmptyJsonResponseError naming its kind, rather than sending an empty body as JSON", (_, value, expectedKind: EmptyJsonValueKind) => {
            const refusal = FailureCapture.thrown(() => new HttpResponse().json(value), EmptyJsonResponseError);

            expect(refusal.valueKind).toBe(expectedKind);
            expect(refusal.code).toBe("http-response-empty-json");
            expect(refusal.message).toContain("send an empty body that no client can parse");
        });

        test("leaves the response's status, body and headers as they were", () => {
            const response = respondedResponse();
            const before = stateOf(response);

            FailureCapture.thrown(() => response.json(undefined), EmptyJsonResponseError);

            expect(stateOf(response)).toEqual(before);
        });

        test("names the kind of value, never the value: a function's name and a symbol's description stay out", () => {
            const sentinels = new RedactionSentinels();
            const namedFunction = Object.defineProperty(function(): void {}, "name", { value: sentinels.plant("function-name") });
            const describedSymbol = Symbol(sentinels.plant("symbol-description"));
            const shapedValue = { secret: sentinels.plant("secret"), toJSON: () => undefined };

            for (const value of [namedFunction, describedSymbol, shapedValue])
            {
                sentinels.assertAbsentFromError(FailureCapture.thrown(() => new HttpResponse().json(value), EmptyJsonResponseError));
            }
        });

        test.each([
            ["null", null, "null"],
            ["false", false, "false"],
            ["zero", 0, "0"],
            ["an empty string", "", "\"\""],
            ["an empty object", {}, "{}"],
            ["an empty array", [], "[]"],
        ])("%s is a JSON value, written as such", (_, value, expectedBody) => {
            expect(new HttpResponse().json(value).body).toBe(expectedBody);
        });

        test("a property holding undefined, a function or a symbol is dropped from the body, as the serialisation drops it, not refused", () => {
            const response = new HttpResponse().json({ id: 1, missing: undefined, loader: () => 1, marker: Symbol("m"), list: [undefined] });

            expect(response.body).toBe("{\"id\":1,\"list\":[null]}");
        });
    });

    describe("a value that serialises", () => {
        test("is read once: each property, and each toJSON(), as the serialisation alone reads them", () => {
            let reads = 0;
            let toJsonCalls = 0;
            const value: Node = {
                shaped: {
                    toJSON: function(): unknown
                    {
                        toJsonCalls += 1;
                        return { ok: true };
                    },
                },
            };
            Object.defineProperty(value, "counted", {
                enumerable: true,
                get: function(): unknown
                {
                    reads += 1;
                    return [1, 2];
                },
            });

            const response = new HttpResponse().json(value, HttpStatus.CREATED);

            expect({ reads, toJsonCalls }).toEqual({ reads: 1, toJsonCalls: 1 });
            expect(response.status).toBe(HttpStatus.CREATED);
            expect(response.body).toBe("{\"shaped\":{\"ok\":true},\"counted\":[1,2]}");
            expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
        });

        test("a resource's output holding an own __proto__ key, spread from a document, writes the key as data and leaves Object.prototype alone", () => {
            const prototypeNamesBefore = Object.getOwnPropertyNames(Object.prototype);
            const meta = JSON.parse('{"__proto__":{"polluted":true},"kept":"as data"}') as Record<string, unknown>;

            const output = DocumentResource.make({ title: "stored", meta: meta });
            const response = new HttpResponse().json(output);

            expect([Object.hasOwn(output, "__proto__"), Object.getPrototypeOf(output) === Object.prototype]).toEqual([true, true]);
            expect(response.body).toBe('{"title":"stored","__proto__":{"polluted":true},"kept":"as data"}');
            expect(Object.getOwnPropertyNames(Object.prototype)).toEqual(prototypeNamesBefore);
            expect(Reflect.get({}, "polluted")).toBeUndefined();
        });
    });
});
