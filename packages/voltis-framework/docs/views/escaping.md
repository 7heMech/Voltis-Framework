# Escaping

Every value a view writes is escaped for the place it sits in, so a visitor's text is shown as text and never read as markup or script. Nothing needs calling: the engine reads each template as HTML, knows where each `${ … }` sits, and writes the value the way that place needs.

```typescript
// The same visitor's value, written in three places
html`
    <p>${ this.props.comment.author }</p>
    <img alt="${ this.props.comment.author }" src="/img/avatar.png">
    <a href="${ this.props.comment.website }">Website</a>
`
```

An author named `<script>alert(1)</script>` is shown as those characters in the paragraph and the `alt`, and a website of `javascript:alert(1)` is written as `about:invalid`, a link that goes nowhere. Where a value cannot be written safely at all, the template is refused the first time it renders, with a message that says what to write instead.

---

## What each place takes

| Place | Takes | Written as |
| --- | --- | --- |
| Between tags | Text, numbers, templates, views, arrays of these, and the HTML `raw()` and the helpers return | Text escaped; templates and views rendered; arrays item by item |
| A quoted attribute's value | Text and numbers | Escaped for the attribute |
| A URL attribute's value (`href`, `src`, `action` and the rest below) | Text and numbers | Escaped, and the whole URL checked |
| Inside a `<title>` or a `<textarea>` | Text and numbers | Escaped as text |
| Between a tag's attributes | A set from [`attributes()`](#attributes-that-come-and-go) | Each attribute written in turn |

In every place, `null`, `undefined` and `false` write nothing, and `true` is refused, since it has no text: write `condition ? content : null`. The one exception is a URL attribute in a mail view, where an address that writes nothing is refused ([In a mail view](#in-a-mail-view)). A plain object, a function that was not called and a Promise are refused with `UnrenderableValueError`, whose message says what was found:

- *"Got a function … Did you forget to call it?"*
- *"Got a Promise … Load the data before rendering, and pass it to the view as a prop."*

An attribute's value is always quoted. A value in an unquoted attribute is refused: write `class="${ tone }"`, not `class=${ tone }`.

---

## `raw()`: HTML the app already trusts

`raw()` marks a string as HTML to write as it is, between tags:

```typescript
import { html, raw } from 'voltis/view';

// HTML written in the app's own code
const STAR_ICON = raw('<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M12 2l3 7h7l-5.5 4 2 7-6.5-4.5L5.5 20l2-7L2 9h7z"/></svg>');

html`<button type="button">${ STAR_ICON } Save</button>`
```

Use it only for HTML the application wrote itself. Nothing a visitor sends can carry the mark that makes a value trusted: a string from a request is text until `raw()` is called on it, and calling `raw()` on a visitor's text undoes the escaping. HTML a visitor wrote is cleaned with [`sanitise()`](./sanitising-html.md) instead. `raw()` is given a string or throws `InvalidRawHtmlError`.

A nested template is the developer's own HTML too, and is written as it is, with its own values escaped.

---

## URLs

A URL attribute's whole value is checked as one URL, the template's own text and the values together, after the browser's own decoding of character references, since a browser reads it whole:

- **No scheme, a relative URL** (`/users/1`, `?page=2`, `#section`), is allowed in a page, and refused in a mail view ([below](#in-a-mail-view)).
- **`http:`, `https:`, `mailto:` and `tel:`** are allowed.
- **Every other scheme is blocked,** `javascript:` and `data:` among them, the two a browser can run as script. The value is written as `about:invalid`, a link that goes nowhere, and a warning is logged on the `View` channel naming the view, the attribute and the scheme, never the URL:

  ```
  [View] WARN  A URL written by a view was blocked and replaced with 'about:invalid': its scheme is not one a page may link to (http, https, mailto, tel, or a relative URL).
    context={ view="ProfileView", attribute="href", scheme="javascript" }
  ```

- **A scheme the check cannot read** is blocked too, with a second warning: a character reference before the first `:` that the check does not know (`jav&unknown;ascript:`). The fix is to write the character itself in the template.

The attributes checked are `href`, `src`, `action`, `formaction`, `poster`, `cite`, `data`, `ping`, `manifest`, `background` and `xlink:href`.

The check decides the scheme, and nothing about where an allowed URL leads: an `https` address on another site passes, since where a link may go is the app's own decision. Build links to the app's own pages with [`this.route()` and `this.url()`](./links-and-redirects.md), which also encode each value, since a value in a path is HTML-escaped, not URL-encoded: `<a href="/users/${ id }">` with an `id` of `../admin` changes the path.

Some addresses are refused outright, since the browser loads and runs what they return and an allowed scheme does not make a visitor's address safe: a value in `<script src>`, in the `href` of a `<link>` that loads a stylesheet or a module, in `<base href>`, and in the `content` of a `<meta http-equiv>`. Write those addresses out.

### In a mail view

A mail view's URLs pass the same scheme check, and two more rules, since an email is read in an inbox, with no page a path could be read against:

- **A relative address is refused,** with `UnrenderableValueError`, when the mail is built: every address in an email is a full URL. A mail view's `route()`, `url()`, `signedRoute()` and `temporarySignedRoute()` return one.

  ```
  Can't write a relative address into 'href' in an email in WelcomeMailView.render near "<p>Confirm your address: <a href=\"". An inbox has no page to read a path against, so every address in an email is a full URL. Build it with route(), url() or a signed route helper, which return one.
  ```

- **An empty address is refused,** `null`, `undefined` and empty text among them, since a link that goes nowhere in an email is nearly always a value that is missing. To leave the attribute out when there is no address, write it with `attributes()`, as in `<a ${ this.attributes({ href: url }) }>`, which leaves out an attribute given `null` or `undefined`. Empty text is refused there too.
- **`embed()` writes a `cid:` address,** which names a file carried inside the email. It must be the attribute's whole value, `src="${ this.embed(path) }"`, and it is written only in a mail view: what `embed()` returns is refused anywhere else.

A value in a `style` attribute is refused in a page's view ([Where a value is refused](#where-a-value-is-refused)); a mail view writes one with its `styles()` helper, which checks each declaration. [Mail views](../mail/mail-views.md) teaches links, styles and images in an email.

---

## Data for a script

No value is written inside a `<script>` block: the block's text is code, and escaping does not make a value safe in code. Hand data to a script with `this.jsonDataBlock()`:

```typescript
html`
    ${ this.jsonDataBlock('cart-data', this.props.cart) }
    ${ this.assets('modules/Shop/resources/cart.ts') }
`
```

```typescript
// modules/Shop/resources/cart.ts
const cart = JSON.parse(document.getElementById('cart-data')?.textContent ?? 'null') as CartJson;
```

It writes a `<script type="application/json">` block with the given id. Nothing in the data can end the block or be read as HTML: every `<`, `>` and `&` is written as its JSON escape, which `JSON.parse()` reads back as the same character. The browser does not run the block, so it needs no nonce.

The data must have a JSON form. A bigint, or an object that holds itself, throws `JsonDataBlockError`, as `undefined`, a function or a symbol at the top does: pass `null` for an empty value. An empty id throws too.

The older pattern of wrapping a script in `<!--` changes nothing here: a value inside a `<script>` is refused either way.

---

## Attributes that come and go

`this.attributes()` writes a set of attributes between a tag's own, for attributes that are there only some of the time:

```typescript
html`<button ${ this.attributes({ type: 'submit', disabled: this.props.isLocked, 'aria-busy': this.props.isSaving ? 'true' : null }) }>Save</button>`
```

- `true` writes the attribute with no value (`disabled`), and `false`, `null` and `undefined` leave it out.
- Text and numbers are written escaped and quoted.
- A URL attribute in the set is checked as one in a template is.
- An event handler (`on…`), `style`, `srcset`, `imagesrcset` and `srcdoc` are refused by name with `InvalidAttributeNameError`, for the reasons on [the refusals below](#where-a-value-is-refused).
- A name starts with a letter and holds only letters, digits, `-`, `_`, `.` and `:`. So the `@click` and `:href` shorthands of client-side libraries are refused: write those out in the template.
- A set is never written into a `<script>`, `<style>`, `<link>`, `<base>` or `<meta>`, or an SVG animation element, whose attributes decide what the browser loads and runs.
- `${ }` between attributes must be followed by a space or the end of the tag.
- Each attribute the set writes carries its own space, so the space before `${ }` is left out of what is written: `<button ${ this.attributes({ type: 'submit', disabled: true }) }>` is written `<button type="submit" disabled>`, and a set that writes nothing leaves `<button>`.

---

## SVG and MathML

A template is read the way a browser reads the place it is in, so SVG and MathML inside a page are followed as SVG and MathML: their text, their attributes and where each element ends. A template nested inside an `<svg>` is compiled for SVG. An icon with an accessible name:

```typescript
html`
    <svg role="img" viewBox="0 0 24 24" width="24" height="24">
        <title>${ this.props.label }</title>
        <path d="M12 2l3 7h7l-5.5 4 2 7-6.5-4.5L5.5 20l2-7L2 9h7z"></path>
    </svg>
`
```

- **HTML that leaves SVG is refused.** A browser takes `<p>`, `<div>`, `<span>` and other HTML tags inside SVG as leaving it, closing the elements around them, so a template placed inside SVG cannot hold one. Put HTML inside a `<foreignObject>`.
- **A `<math>` inside SVG, or an `<svg>` inside MathML,** is refused: put it inside a `<foreignObject>`, or a MathML `<mi>`, `<mtext>` or `<annotation-xml>`.
- **Every element is closed, in the order it was opened.** An end tag inside SVG or MathML that closes no element in order is refused, and so is a template that ends with an `<svg>`, a `<math>` or an element inside one still open.
- **Sanitised HTML and stacks are refused inside SVG and MathML.** `sanitise()` cleans HTML for a page's own level, and a browser reads tags inside SVG by other rules.
- **A CDATA section's text** is read with no character references, so a value is refused inside one.

## `<noscript>`

Content inside a `<noscript>` is followed as a browser with scripting off reads it, so it can hold a fallback for a page's scripts, such as a tracking pixel or a stylesheet:

```typescript
html`
    <noscript>
        <img src="${ this.props.pixelUrl }" alt="" width="1" height="1">
        <link rel="stylesheet" href="/css/no-script.css">
    </noscript>
`
```

A `</noscript` written inside a tag, an attribute, a comment or a raw-text element within a `<noscript>` is refused, since a browser with scripting on ends the `<noscript>` there. A `<noscript>` left open at the end of a template is refused. Stacks cannot be placed inside one.

---

## Where a value is refused

Each refusal is a `TemplatePositionError`, thrown the first time the template renders, with a `reason` and a message naming the view and quoting the text near the value.

| `reason` | Refused | Write instead |
| --- | --- | --- |
| `unquoted-attribute` | A value in an attribute with no quotes | `name="${ value }"` |
| `inside-script` | A value inside a `<script>` block | [`jsonDataBlock()`](#data-for-a-script), read from the script |
| `inside-style` | A value inside a `<style>` block | A class, or a CSS custom property set by a class. A mail view writes the value into the element's `style` attribute with `styles()` |
| `inside-comment` | A value inside a comment or a declaration | Remove it |
| `tag-name` | A value as a tag's name | Write the tag out, and choose between templates |
| `attribute-name` | A value as part of an attribute's name | Write the name out, or use `attributes()` |
| `event-handler-attribute` | A value in any attribute whose name starts with `on`, since a browser runs it as script | Attach the handler from a script. A custom attribute takes a `data-` name |
| `style-attribute` | A value in `style`, which a browser reads as CSS. It is refused when the value is written, not when the template is first read | A class. A mail view writes the value with `styles()`, which checks it |
| `srcset-attribute` | A value in `srcset` or `imagesrcset`, which hold several URLs | Write it out |
| `srcdoc-attribute` | A value in `srcdoc`, which a browser reads as a page of HTML | Serve the frame's page from a route, and set its `src` |
| `animation-attribute` | A value in any attribute of an SVG `<set>`, `<animate>`, `<animateTransform>` or `<animateMotion>`, which can set another element's link | Write the animation's values out |
| `script-address` | A value in `<script src>` | Write the address out |
| `link-address` | A value in the `href` of a stylesheet or module-preload `<link>`, or one whose `rel` is a value | Write the address, or the `rel`, out |
| `base-address` | A value in `<base href>`, which moves every relative address | Write it out |
| `meta-directive` | A value in a `<meta http-equiv>`'s `content`, an instruction such as a redirect | Write it out, or send it as a response header |
| `attribute-set-on-restricted-tag` | `attributes()` in a `<script>`, `<style>`, `<link>`, `<base>`, `<meta>` or SVG animation element | Write the attributes out |
| `after-less-than-in-text-element` | A value after a `<` written inside a `<title>` or a `<textarea>` | Write the `<` as `&lt;` |
| `tag-slot-not-separated` | `${ }` between attributes with no space after it | Add the space |
| `inside-raw-text-element` | A value inside an `<xmp>`, `<iframe>`, `<noembed>` or `<noframes>`, whose content a browser reads as raw text | Another element |
| `plaintext-element` | A `<plaintext>` element, after which a browser reads the rest of the page as text | A `<pre>`, with the text as a value |
| `inside-cdata` | A value inside a CDATA section | Write it outside the section |
| `inside-end-tag` | A value inside an end tag | Remove it |
| `noscript-end-in-markup` | A `</noscript` inside a tag, an attribute, a comment or raw text, within a `<noscript>` | Remove it, or write its `<` as `&lt;` in an attribute |
| `unfollowable-end-tag` | An end tag inside SVG or MathML that closes no element in order | Close each element in the order it was opened |
| `misnested-svg-or-math` | A `<math>` inside SVG, or an `<svg>` inside MathML | A `<foreignObject>`, or a MathML `<mi>`, `<mtext>` or `<annotation-xml>` |
| `leaves-enclosing-foreign-content` | An HTML tag such as `<p>` in a template placed inside SVG or MathML | A `<foreignObject>` |
| `attribute-decides-how-content-is-read` | A value in the `encoding` of a MathML `<annotation-xml>`, or in the attributes a set adds to a `<font>` or an `<annotation-xml>` inside SVG or MathML | Write the attribute out |
| `unclosed-element` | A template that ends with an `<svg>`, a `<math>`, an element inside one, or a `<noscript>` still open | Close it |
| `unterminated-template` | A template that ends inside a tag, an attribute, a comment, a CDATA section, or a `<script>`, `<style>`, `<title>` or `<textarea>` | Each template is a whole piece of HTML |
| `invalid-escape-sequence` | Template text with an escape JavaScript cannot read, such as a lone `\u` | Fix the escape |

### Comments

A comment ends where a browser ends it. The short forms `<!-->` and `<!--->` are empty comments, and a comment closed with `--!>` ends there, so a value written after one is placed by what follows it, not taken for part of the comment.

---

## Related

- [Sanitising HTML](./sanitising-html.md) — showing HTML a visitor wrote, which escaping would show as text.
- [Security](./security.md) — what escaping protects, and the places where it is the app's own job.
- [Links and redirects](./links-and-redirects.md) — building URLs that encode each value.
- [Views and templates](./views-and-templates.md) — values, conditions and lists in a template.
- [Errors](./errors.md) — `TemplatePositionError`, `UnrenderableValueError`, `JsonDataBlockError` and `InvalidAttributeNameError`.
- [Mail views](../mail/mail-views.md) — links, styles and images in an email, and what a mail view refuses beyond a page's view.
