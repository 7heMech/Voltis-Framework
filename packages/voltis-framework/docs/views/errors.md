# View errors

Every error the view layer throws extends `ViewError` from `voltis/view`, which extends `Error`, and carries a stable `code`. Most are met while writing a view: each message names the view, quotes the template text just before the value, and says what to write instead.

```typescript
import { ViewError, TemplatePositionError } from 'voltis/view';

if (error instanceof TemplatePositionError)
{
    console.log(error.reason);   // "unquoted-attribute"
}
```

In a minified build, a view's class name is mangled, so a message names it by its mangled name. Declare `public static readonly displayName = 'CartView'` on a view whose name you want to read in production logs ([Views and templates](./views-and-templates.md#a-views-name-in-a-production-build)).

---

## Writing a template

| Error | Code | Thrown when |
| --- | --- | --- |
| `TemplatePositionError` | `view-template-position` | A template puts a value where none can be written safely, or its text is not a whole piece of HTML. Thrown the first time the template renders. `reason` names the place; every reason, with its rewrite, is on [Escaping — Where a value is refused](./escaping.md#where-a-value-is-refused) |
| `UnrenderableValueError` | `view-unrenderable-value` | A `${ … }` holds something that cannot be written where it sits: a plain object, a function that was not called, a Promise, `true`, or, in an attribute, a `<title>` or a `<textarea>`, anything but text or a number. In a mail view, also an empty or a relative address in a URL attribute, and what `embed()` returns written beside other text or outside a mail view ([Escaping — In a mail view](./escaping.md#in-a-mail-view)) |
| `InvalidRawHtmlError` | `view-invalid-raw-html` | `raw()` was given something that is not a string |
| `ViewNestingError` | `view-nesting-too-deep` | Views, templates or arrays are nested too deep: a view's `render()` most likely returns the view itself, two views return each other, or an array holds itself |
| `InvalidRenderResultError` | `view-invalid-render-result` | A view's `render()` returned neither a template nor a view. Met from plain JavaScript or past a type cast, since the types refuse it |
| `InvalidRenderableError` | `view-invalid-renderable` | The renderer was handed something that is neither a view nor a template. Met from plain JavaScript or past a cast |

## Helpers

| Error | Code | Thrown when |
| --- | --- | --- |
| `ViewHelperUnavailableError` | `view-helper-unavailable` | A helper was called outside a render (in a view's constructor, or after `render()` returned), a form helper was called where there is no session to read (`ViewRenderer.render()`, an error view), or a link helper where there is nothing to build URLs with |
| `InvalidAttributeNameError` | `view-invalid-attribute-name` | `attributes()` was given a name it cannot write: an event handler, `style`, `srcset`, `srcdoc`, or a name that does not start with a letter |
| `JsonDataBlockError` | `view-json-data-block` | `jsonDataBlock()` was given no id, or data with no JSON form |
| `ViewStackError` | `view-stack` | A push to a stack no view in the page placed, a stack placed twice or anywhere but between tags, or a push of something that is not a template. `reason` names which |
| `InvalidSanitiserInputError` | `view-invalid-sanitiser-input` | `sanitise()` was given something that is not a string |
| `InvalidSanitisationPolicyError` | `view-invalid-sanitisation-policy` | A sanitisation policy asked to keep something no policy can keep, such as a `<script>`. Thrown as the file that builds the policy loads |

## Mail views

Both are exported from `voltis/view`, beside the errors above. A mail view is the Mail module's, but these come from the view layer that renders it ([Mail views](../mail/mail-views.md)).

| Error | Code | Thrown when |
| --- | --- | --- |
| `InvalidStyleDeclarationError` | `view-invalid-style-declaration` | `styles()` was given a declaration it cannot write into a `style` attribute: a property name that is not a plain camelCase name, a value that is not text or a number, or one that could end the declaration, start another, load an address, or call a CSS function that is not on its list. `propertyName` names the property, and the message never repeats the value |
| `ViewKindMismatchError` | `view-kind-mismatch` | A page's `View` was placed in an email, or a `MailView` in a page, or handed to `ViewRenderer.render()`. Each kind's helpers read what only its own kind of render gives, so the mix is refused where it is made. `viewName`, `viewKind` and `renderKind` say which |

## The front end

| Error | Code | Thrown when |
| --- | --- | --- |
| `AssetEntryNotFoundError` | `view-asset-entry-not-found` | `assets()` names an entry the front end does not have: one not written as a path from the app's root, one with no file at that path, or, against a build, one missing from `entries` in `vite.config.ts`, which development does not catch |
| `AssetManifestMissingError` | `view-asset-manifest-missing` | `assets()` found no build and no running Vite development server |
| `AssetManifestInvalidError` | `view-asset-manifest-invalid` | The build's manifest cannot be read or is not in Vite's shape. Thrown as the server starts, so it stops `serve`; a command never reads the manifest |
| `ServerImportInBrowserCodeError` | `view-server-import-in-browser-code` | Browser code imports server code: a `voltis/*` path but `voltis/client`, a `#voltis/*` path, `bun` or a `node:` module, or a file only the server reads, since each can hold or read secrets: the app's configuration (`config/`, a module's `config/`), its environment (`env.schema.ts`, `.env`, `.env.*`) or a file that starts it (`bootstrap/`, `main.ts`), however the import is written, from a page or a worker, or in a `new URL(…, import.meta.url)`. Thrown by the Vite plugin, in a build and in the development server, naming the file ([What browser code may import](../frontend/browser-and-server-code.md)) |
| `ServerFileInBrowserBuildError` | `view-server-file-in-browser-build` | A file the build is about to write for the browser holds a file only the server reads, which Vite brought in without an import the plugin checks, such as through a stylesheet's `url()`. The build's last check, so nothing is written. `filePath` names the file and `outputFileName` the build file that held it |
| `InvalidVitePluginOptionsError` | `view-invalid-vite-plugin-options` | `voltis()` in `vite.config.ts` was given options it cannot use, such as no `entries` |
| `UnusableDevelopmentServerAddressError` | `view-unusable-development-server-address` | The Vite development server has no fixed address pages can load from, such as port `0` |

An error named `UnhandledTemplateStateError` means a fault in the framework, not in a template. Report it with the template that caused it.

---

## Errors other modules raise for views

| Error | From | Thrown when |
| --- | --- | --- |
| `ViewRenderingUnavailableError` | `voltis/http` | `response.view()` on a response built with no view renderer, as a `Context` a test builds by hand is |
| `SessionNotStartedError` | `voltis/session` | A form helper (`old()`, `errors()`, `csrfInputField()`, `csrfMetaTag()`) on a route the session middleware does not run on |
| `InvalidErrorViewMappingError` | `voltis/http` | At boot: an `errorViews` key that is not `default` or a status from 400 to 599, a value that is not a view class, or a key mapped twice ([Error pages](./error-pages.md)) |
| `InvalidMethodSpoofingSettingError` | `voltis/http` | At boot: `http.allowMethodSpoofing` is not `true` or `false` ([Forms](./forms.md#a-form-that-updates-or-deletes)) |
| `DuplicateFallbackRouteError`, `ScopedFallbackRouteError` | `voltis/http` | A second fallback route, or one in a group with a prefix, a domain or a subdomain ([Routing](../core-concepts/routing.md#the-fallback-route)) |
| `MailHelperUnavailableError` | `voltis/mail` | A mail class's link helper was called in its constructor or on a mail built with `new`, a link helper ran in an app with no HTTP module, or an HTML body was sent from an app with no View module. A mail view rendered by hand fails with `ViewKindMismatchError` or `ViewHelperUnavailableError` instead ([Mail — Errors](../mail/errors.md)) |
| `InvalidApplicationUrlError` | `voltis/http` | A mail view's link helper, which always builds a full URL, was called while `app.url` is `""` ([URL generation](../core-concepts/url-generation.md#when-appurl-cannot-be-used)) |

---

## Related

- [Escaping](./escaping.md) — every place a value is refused, with its message and the rewrite.
- [Views and templates](./views-and-templates.md) — writing a view, and naming it in a production build.
- [Assets and Vite](../frontend/assets-and-vite.md) — the entries, the manifest and the Vite plugin behind the front-end errors.
- [Error pages](./error-pages.md) — `errorViews`, which `InvalidErrorViewMappingError` checks.
- [Exception handling](../core-concepts/exception-handling.md) — how an error thrown while a view renders becomes the response.
- [Mail — Errors](../mail/errors.md) — the `MailError` family, and the view errors a mail view meets.
