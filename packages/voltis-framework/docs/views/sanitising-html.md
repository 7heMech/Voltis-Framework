# Sanitising HTML

A view escapes every value, so HTML a visitor wrote, a comment from a rich text editor say, is shown as its tags. To show it as HTML, clean it first with `this.sanitise()`, which keeps formatting and drops everything that could run or change the page:

```typescript
html`
    <article class="comment">
        ${ this.sanitise(this.props.comment.body) }
    </article>
`
```

A body of `<p>Great <strong>post</strong><script>steal()</script></p>` is shown as *Great **post*** with the script gone.

---

## What is kept

With no policy, `sanitise()` keeps text formatting, paragraphs, headings, lists, quotes, code, tables and links:

| Kept | Tags |
| --- | --- |
| Blocks | `p`, `br`, `hr`, `blockquote`, `pre` |
| Headings | `h1` to `h6` |
| Lists | `ul`, `ol`, `li`, `dl`, `dt`, `dd` |
| Text | `a`, `abbr`, `b`, `cite`, `code`, `del`, `em`, `i`, `ins`, `kbd`, `mark`, `q`, `s`, `samp`, `small`, `strong`, `sub`, `sup`, `u`, `var` |
| Tables | `table`, `caption`, `thead`, `tbody`, `tfoot`, `tr`, `th`, `td` |

The only attributes kept are a link's `href` and `title`, an `abbr`'s `title`, an `ol`'s `start`, and a table cell's `colspan` and `rowspan` (and a `th`'s `scope`).

Everything else is removed. A tag that is not kept is dropped and the text inside it kept, apart from a `<script>` or a `<style>`, whose content goes with it. Whatever a policy keeps, an address in an attribute is kept only when it is `http`, `https`, `mailto`, `tel` or a path within the site; one written `//other.example/`, which would leave the site, is removed.

`sanitise()` takes a string, and throws `InvalidSanitiserInputError` for anything else. What it returns is written as HTML between tags, never inside SVG or MathML.

---

## A policy for a rich text editor

An editor that writes images, figures and highlighted code needs more than the standard tags. Build a policy from the standard one, saying what else to keep, once, at the top of a file:

```typescript
// modules/Blog/Interface/Views/articlePolicy.ts
import { SanitisationPolicy } from 'voltis/view';

export const articlePolicy = SanitisationPolicy.standard()
    .allowTags('img', 'figure', 'figcaption')
    .allowAttributes('img', ['src', 'alt', 'width', 'height'])
    .allowClasses('code', ['language-*'])
    .disallowTags('h1');
```

```typescript
html`<article>${ this.sanitise(this.props.article.body, articlePolicy) }</article>`
```

| Method | Keeps |
| --- | --- |
| `allowTags(...tags)` | These tags too, with no attributes on them yet |
| `disallowTags(...tags)` | No longer these tags, nor their attributes or classes; their text is kept |
| `allowAttributes(tag, attributes)` | These attributes on a tag the policy keeps |
| `allowClasses(tag, classes)` | These classes on a tag the policy keeps, where `*` stands for any run of characters (`language-*` keeps `language-ts`); every other class is removed |
| `allowImagesFrom(...hosts)` | An image only when it loads over `https` from one of these hosts ([below](#images-from-a-bucket)) |
| `allowInlineImages()` | A pasted image that carries its picture as its address ([below](#pasted-images)) |
| `allowFramesFrom(...hosts)` | An embedded player from one of these hosts ([below](#embedded-players)) |

- **A policy never changes.** Each method returns a new policy, so one built once can be shared, and built on: `articlePolicy.allowTags('video')` leaves `articlePolicy` as it was.
- **Keep it beside what uses it,** exported as a constant: a file next to the view, or beside the service that cleans at storage, so the two use the same one.
- **What no policy can keep** is refused where the policy is built, so a mistake fails as the file loads, with `InvalidSanitisationPolicyError`: scripts and styles, `<link>`, `<meta>` and `<base>`, embedded objects (`object`, `embed`, `applet`), forms and their fields, SVG and MathML, the document's own tags, event-handler attributes, and the `style`, `srcset` and `srcdoc` attributes. Each would run code or change what the page is.

### Cleaning at storage, or at display

`this.sanitise()` cleans each time the page renders. To clean once, when the HTML is saved, inject `HtmlSanitiser` where it is stored and keep the cleaned HTML:

```typescript
// Illustrative — modules/Blog/Application/Services/ArticlePublisher.ts
public constructor(private readonly sanitiser: HtmlSanitiser, private readonly articles: ArticleRepositoryInterface)
{
    super();
}

public async publish(draft: ArticleDraft): Promise<void>
{
    const cleanBody = this.sanitiser.sanitise(draft.body, articlePolicy);

    // ...store cleanBody's HTML with the article
}
```

Use the same policy in both places. Cleaning at display as well is cheap, and protects pages from HTML stored before a policy was tightened.

---

## Images, players and uploads

### Images from a bucket

`allowImagesFrom()` keeps an image only when it loads over `https` from a host the policy names:

```typescript
export const articlePolicy = SanitisationPolicy.standard()
    .allowTags('img')
    .allowAttributes('img', ['src', 'alt'])
    .allowImagesFrom('my-bucket.s3.eu-west-2.amazonaws.com');
```

- **Name the hosts.** Without them, whoever wrote the HTML can show a picture from any site, or count who reads the page through a tracking pixel.
- **An image from anywhere else, or over `http`, loses its address.** An address within the site (`/images/a.png`) is still kept, and so is an inline picture when `allowInlineImages()` is also called.
- **Each host is written whole,** as the bucket's own domain or the CDN in front of it, with no scheme, port, path or wildcard.
- **It covers `<img>` alone.** The address of a video or an audio element a policy keeps is checked for its scheme only.
- **The policy must already keep `<img>` with its `src`.**

### Pasted images

Most editors write a pasted image as the picture itself: `<img src="data:image/png;base64,…">`. `allowInlineImages()` keeps one when it is a PNG, JPEG, GIF, WebP or AVIF. Any other inline address is removed, an SVG's among them, since an SVG can hold script.

An inline picture is stored in full inside the HTML, so it makes the HTML large, and a large one counts against the request body limit, `http.maxBodySize`, when the editor posts it. Uploading images to a bucket, below, keeps them out of the HTML.

### Embedded players

`allowFramesFrom()` keeps a frame, such as an embedded video, when it loads over `https` from a host the policy names:

```typescript
SanitisationPolicy.standard().allowFramesFrom('www.youtube-nocookie.com', 'player.vimeo.com')
```

- Each host is written whole: `www.youtube-nocookie.com` is a host of its own, beside `www.youtube.com`.
- A frame from any other host is removed entirely.
- A kept frame keeps only its `src`, `width`, `height`, `title`, `allowfullscreen` and `loading`, and the sanitiser writes its own `sandbox`, so the framed page can run its player but cannot move this page to another address.

### Uploading straight to the bucket

Voltis has no file upload support yet, so an editor's images go straight from the browser to a bucket, and only their addresses reach the app. The pattern:

1. **A route checks and signs.** It checks the user, and the file's type and size as the browser reports them, then signs a short-lived upload address with Bun's built-in S3 client, under a key the server chooses, never the file's own name.
2. **The browser uploads** the file to that address with a `PUT`.
3. **The editor puts the file's address** into the HTML, which the policy keeps because it names the bucket.

```typescript
// env.schema.ts
UPLOADS_BUCKET:     { type: 'string', optional: true },
UPLOADS_REGION:     { type: 'string', optional: true },
UPLOADS_ACCESS_KEY: { type: 'string', optional: true },
UPLOADS_SECRET_KEY: { type: 'string', optional: true },
```

```typescript
// config/uploads.ts
import { env } from 'voltis/config';

export const uploadsConfig = {
    bucket:    env<string>('UPLOADS_BUCKET'),
    region:    env<string>('UPLOADS_REGION'),
    accessKey: env<string>('UPLOADS_ACCESS_KEY'),
    secretKey: env<string>('UPLOADS_SECRET_KEY'),
};
```

```typescript
// Illustrative — modules/Blog/Infrastructure/Services/ImageUploadSigner.ts
import { S3Client } from 'bun';
import { config } from 'voltis/config';

export class ImageUploadSigner
{
    private readonly client = new S3Client({
        bucket: config.getOrFail<string>('uploads.bucket'),
        region: config.getOrFail<string>('uploads.region'),
        accessKeyId: config.getOrFail<string>('uploads.accessKey'),
        secretAccessKey: config.getOrFail<string>('uploads.secretKey'),
    });

    /** A signed address the browser may PUT one image to, for the next five minutes. */
    public signUpload(contentType: string): { readonly key: string; readonly uploadUrl: string }
    {
        const key = `articles/${crypto.randomUUID()}`;
        const uploadUrl = this.client.presign(key, { method: 'PUT', expiresIn: 300, type: contentType });

        return { key: key, uploadUrl: uploadUrl };
    }
}
```

- **Pass the credentials explicitly.** Bun reads `S3_*` and `AWS_*` variables on its own when no credentials are given, but a Voltis app declares them in `env.schema.ts` and reads them through `config()`, so the env contract stays the one place they are declared.
- **Bun's `S3Client` speaks the S3 API,** so it works with Cloudflare R2 and MinIO too, given their `endpoint`.
- **The bucket needs a CORS rule** that allows the app's origin to `PUT`.
- **The checks in the route are what the browser reports.** Limits the bucket must hold whatever the browser sends, a maximum size say, belong in the bucket's own rules.

---

## The content security policy

A sanitisation policy and a [content security policy](./security.md#what-a-policy-blocks) are two lists the app keeps in step by hand: what the sanitiser keeps, the browser must also be allowed to load.

| Policy option | Content security policy |
| --- | --- |
| `allowImagesFrom(host)` | the host in `img-src` |
| `allowInlineImages()` | `data:` in `img-src` |
| `allowFramesFrom(host)` | the host in `frame-src` |
| Uploading straight to a bucket | the bucket's host in `connect-src`, on the page that uploads |

The policy for the editor above, with images from the bucket, pasted pictures and a video player:

```typescript
// config/http.ts, inside securityHeaders
contentSecurityPolicy: {
    policy: "default-src 'self'; "
        + "script-src 'self' 'nonce-{csp-nonce}'; "
        + "style-src 'self' 'nonce-{csp-nonce}'; "
        + "img-src 'self' data: https://my-bucket.s3.eu-west-2.amazonaws.com; "
        + "frame-src https://www.youtube-nocookie.com; "
        + "connect-src 'self' https://my-bucket.s3.eu-west-2.amazonaws.com; "
        + "object-src 'none'; base-uri 'self'; form-action 'self'",
},
```

---

## Related

- [Escaping](./escaping.md) — why a visitor's HTML is shown as text until it is cleaned.
- [Security](./security.md) — the content security policy, and the places where escaping is the app's own job.
- [Building with Vue](../frontend/building-with-vue.md) — showing a visitor's HTML in a Vue page, which `v-html` does not clean.
- [Request size limits](../core-concepts/http/request-size-limits.md) — `http.maxBodySize`, which a body full of inline pictures counts against.
- [Configuration](../config/index.md) — declaring the bucket's settings in `env.schema.ts` and reading them with `config()`.
