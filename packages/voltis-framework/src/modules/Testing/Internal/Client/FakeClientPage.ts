import type { ClientPage, ClientPageElement } from "@voltis/modules/Client/Types/ClientPage";

/**
 * The page `VoltisClient` reads and writes, for its `page` option: an
 * origin, and a `csrf-token` meta tag when one is given or once the
 * client has added one. It answers only the one selector the client
 * asks, and records every selector it was asked, so a case can show the
 * client never read the page on a `GET`.
 *
 * `csrfTokenInMetaTag` is what the tag holds now, so a case can show
 * the client wrote a token an answer carried.
 */
export class FakeClientPage implements ClientPage
{
    public static readonly displayName: string = "FakeClientPage";

    private static readonly CSRF_META_NAME: string = "csrf-token";

    private static readonly CSRF_META_SELECTOR: string = "meta[name=\"csrf-token\"]";

    public readonly location: { readonly origin: string };
    public readonly document: ClientPage["document"];

    /** Every selector the page was asked for, in order. */
    public readonly selectorsAsked: string[] = [];

    /** The name of every element the client asked the page to make, in order. */
    public readonly createdTagNames: string[] = [];

    /** The attributes of every element in the page's `<head>`, in the order they were added. */
    private readonly headElements: Map<string, string>[] = [];

    /** The attributes behind each element this page handed out, so `appendChild()` accepts only an element of its own. */
    private readonly attributesByElement: WeakMap<object, Map<string, string>> = new WeakMap();

    /**
     * `csrfToken` is the meta tag's `content`: `null` for a page with no
     * tag at all, and a string (empty included) for a page with one.
     * `hasHead: false` is a document with no `<head>` to add a tag to.
     */
    public constructor(options: { readonly origin?: string; readonly csrfToken?: string | null; readonly hasHead?: boolean } = {})
    {
        const csrfToken = options.csrfToken ?? null;

        if (csrfToken !== null)
        {
            this.headElements.push(new Map([["name", FakeClientPage.CSRF_META_NAME], ["content", csrfToken]]));
        }

        this.location = { origin: options.origin ?? "https://app.example.com" };
        this.document = {
            querySelector: (selectors: string): ClientPageElement | null => this.findElement(selectors),
            createElement: (tagName: string): ClientPageElement => this.createElement(tagName),
            head: options.hasHead === false
                ? null
                : { appendChild: (element: object): unknown => this.addToHead(element) },
        };
    }

    /** What the page's `csrf-token` meta tag holds, or `null` when the page has no such tag. */
    public get csrfTokenInMetaTag(): string | null
    {
        return this.csrfMetaTagAttributes()?.get("content") ?? null;
    }

    private findElement(selectors: string): ClientPageElement | null
    {
        this.selectorsAsked.push(selectors);

        const metaTagAttributes = selectors === FakeClientPage.CSRF_META_SELECTOR ? this.csrfMetaTagAttributes() : null;

        return metaTagAttributes === null ? null : this.elementOver(metaTagAttributes);
    }

    private createElement(tagName: string): ClientPageElement
    {
        this.createdTagNames.push(tagName);

        return this.elementOver(new Map());
    }

    /** Adds an element this page made to its `<head>`, and refuses anything else. */
    private addToHead(element: object): unknown
    {
        const attributes = this.attributesByElement.get(element);

        if (attributes === undefined)
        {
            throw new Error("FakeClientPage was asked to add an element it did not make to its <head>.");
        }

        this.headElements.push(attributes);

        return element;
    }

    private csrfMetaTagAttributes(): Map<string, string> | null
    {
        return this.headElements.find((attributes) => attributes.get("name") === FakeClientPage.CSRF_META_NAME) ?? null;
    }

    private elementOver(attributes: Map<string, string>): ClientPageElement
    {
        const element: ClientPageElement = {
            getAttribute: function (attributeName: string): string | null
            {
                return attributes.get(attributeName) ?? null;
            },
            setAttribute: function (attributeName: string, value: string): void
            {
                attributes.set(attributeName, value);
            },
        };

        this.attributesByElement.set(element, attributes);

        return element;
    }
}
