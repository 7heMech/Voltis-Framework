# HTTPS and TLS

Voltis serves plain HTTP. An app that people reach over HTTPS runs behind something that holds the certificate and handles TLS: a reverse proxy such as nginx or Caddy, a cloud load balancer, or Cloudflare. That is the standard production set-up, and the framework is built for it: once the app trusts the proxy in front of it, `request.secure()` is `true`, HSTS is sent, and `request.clientIp()` is the visitor's address.

> **Serving TLS from Voltis itself is not yet implemented.** Bun can serve TLS, and Voltis will offer it in a later release. Until then, use one of the set-ups on this page.

```
browser ──HTTPS──▶ proxy (holds the certificate) ──HTTP──▶ Voltis on 127.0.0.1:8080
```

---

## What the proxy tells the app

The connection the app sees comes from the proxy, over plain HTTP. The proxy says what it received in forwarded headers: `X-Forwarded-Proto` names the scheme the visitor used, and `X-Forwarded-For` names the visitor's address. Voltis reads those headers only from a proxy you list in `TRUSTED_PROXIES`, since any client can send them ([Trusted proxies](../core-concepts/http/trusted-proxies.md)).

Some of the app does not depend on them:

- **Links and redirects** are built on `app.url`, never on the request, so they are right whatever the proxy sends.
- **The session's cookie is marked `Secure`** in production (`APP_ENV=production`), whatever scheme the request reports.

The rest reads what the trusted proxy forwards:

- `request.secure()` and `request.scheme()`, and `request.url.full()`.
- **HSTS**, which is sent only on a request that resolves as secure. The server warns as it starts when HSTS is on, `app.url` is `https`, and no trusted proxy can say the request was secure.
- `request.clientIp()`, which the request log records, and which each session records for its list of devices.

---

## The settings every set-up needs

```bash
# .env on the server
APP_ENV=production
APP_URL=https://app.example.com

# Listen on the loopback interface only, so nothing reaches the app
# except a process on the same server: the proxy.
APP_HOSTNAME=127.0.0.1
APP_PORT=8080

# The proxy connects from 127.0.0.1.
TRUSTED_PROXIES=127.0.0.1
TRUSTED_PROXY_HEADERS=for,proto
TRUSTED_HOSTS=app.example.com
```

- **`APP_URL`** is your public `https` address. Links, redirects and the links in auth mail are built on it, and the CSRF check compares a browser's `Origin` header with it. In production the server warns as it starts when an app that signs users in has an `app.url` that is not `https`.
- **`APP_HOSTNAME=127.0.0.1`** keeps the app out of reach of every other machine, so no request can go round the proxy, even when a firewall rule is missing. When the proxy runs on another machine, such as a load balancer, bind to the private interface instead, and let only the proxy reach the port.
- **`TRUSTED_PROXIES`** names the proxy's address, so its forwarded headers are read. Name only the proxy that connects to the app.
- **`TRUSTED_PROXY_HEADERS=for,proto`** reads the visitor's address and scheme, and nothing else. The host comes from the `Host` header the proxy passes on. Cloudflare does not set `X-Forwarded-Host` or `X-Forwarded-Port`, and nginx sets only the headers you name, so a value a visitor sent in either could reach the app: leaving them out means the app never reads one.
- **`TRUSTED_HOSTS`** refuses a request for any host you do not serve, with a `400` ([Trusted hosts](../core-concepts/http/trusted-hosts.md)).
- **`APP_ENV=production`** marks cookies `Secure`, the session's included, and turns on the production warnings.

To send HSTS, turn it on in `config/http.ts` once the proxy is trusted:

```typescript
// config/http.ts, inside securityHeaders:
hsts: {},   // the standard one-year policy
```

Read [Security response headers — HSTS](../core-concepts/http/security-headers.md#strict-transport-security-hsts) first: `includeSubDomains`, on by default, reaches every subdomain of the domain.

---

## Behind nginx on the same server

nginx holds the certificate, such as one from Let's Encrypt, which certbot renews for you, and passes each request to the app on `127.0.0.1`:

```nginx
# Send plain HTTP visitors to the HTTPS address.
server {
    listen 80;
    server_name app.example.com;
    return 301 https://app.example.com$request_uri;
}

server {
    listen 443 ssl;
    server_name app.example.com;

    ssl_certificate     /etc/letsencrypt/live/app.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/app.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

`proxy_set_header Host $host` passes the visitor's host on; without it, nginx sends the upstream's address (`127.0.0.1:8080`), which `TRUSTED_HOSTS` refuses. Event streams need nothing more here: they turn nginx's buffering off themselves, and their heartbeat keeps a quiet stream inside nginx's read timeout ([HTTP server — Streaming and long-lived connections](../servers/http.md#streaming-and-long-lived-connections)).

---

## Behind Cloudflare

With Cloudflare in front, the browser's HTTPS connection ends at Cloudflare, which holds the certificate for your domain. What you choose is how Cloudflare reaches your server, and that hop must be encrypted too.

> **Never use Cloudflare's Flexible encryption mode.** With Flexible, Cloudflare reaches your server over plain HTTP across the internet, while still telling the app the visitor used HTTPS (`X-Forwarded-Proto: https`). The app then reports the request as secure and sends HSTS, although passwords and session cookies crossed the internet unencrypted between Cloudflare and your server.
>
> **Full** (without "strict") encrypts the hop but accepts any certificate, so it does not check that it reached your server. Use a Cloudflare Tunnel or Full (strict).

These set-ups keep the hop encrypted:

- **A Cloudflare Tunnel straight to Voltis,** the one to choose unless you need nginx: nothing on the server is open to the internet, and there is no certificate to manage.
- **nginx with a certificate you manage,** in Cloudflare's Full (strict) mode: for an app that has nginx in front of it anyway.

The Voltis settings are the same in both: [the settings every set-up needs](#the-settings-every-set-up-needs), with `TRUSTED_PROXIES=127.0.0.1`, since `cloudflared` or nginx connects to the app from the same server.

### Recommended: a Cloudflare Tunnel straight to Voltis

```
browser ──HTTPS──▶ Cloudflare ──encrypted tunnel──▶ cloudflared ──HTTP on 127.0.0.1──▶ Voltis
```

`cloudflared`, Cloudflare's connector, runs on your server and opens an outbound, encrypted connection to Cloudflare. Requests for your hostname come down that connection, and `cloudflared` passes each one to the app on `127.0.0.1`.

- **No port is open.** The server accepts no inbound HTTP or HTTPS, so nothing can reach the app except through Cloudflare, and the server's address is of no use to anyone who finds it.
- **No certificate lives on the server,** so there is nothing to install or renew.
- **No list of Cloudflare's addresses to keep up to date,** in a firewall or in nginx.

#### Setting one up

You can create the tunnel in the Cloudflare dashboard, which gives the command that installs `cloudflared` on your server and lets you add the hostname there. From the command line, on the server:

```bash
# Sign in to Cloudflare and choose your domain.
cloudflared tunnel login

# Create the tunnel. This writes its credentials file and prints its id.
cloudflared tunnel create my-app

# Point app.example.com at the tunnel, with a DNS record Cloudflare adds.
cloudflared tunnel route dns my-app app.example.com
```

Then route the hostname to the app's address in the tunnel's configuration file:

```yaml
# /etc/cloudflared/config.yml
tunnel: <tunnel-id>
credentials-file: /etc/cloudflared/<tunnel-id>.json

ingress:
  - hostname: app.example.com
    service: http://127.0.0.1:8080
  # Every other hostname is refused.
  - service: http_status:404
```

Then:

1. Run `cloudflared` as a system service, so it starts with the server. Cloudflare's tunnel documentation gives the command for your system.
2. Turn on **Always Use HTTPS** in Cloudflare, so a visitor who types `http://` is sent to the `https` address before any request reaches the app.
3. Close inbound ports 80 and 443 on the server's firewall: nothing needs them.

**Leave `httpHostHeader` unset** in the tunnel's settings. With it set, `cloudflared` sends that value as the `Host` header and moves the visitor's host into `X-Forwarded-Host`, which the app does not read with `TRUSTED_PROXY_HEADERS=for,proto`, so `TRUSTED_HOSTS` refuses every request.

#### What Voltis sees behind a tunnel

`cloudflared` passes each request on as Cloudflare received it: it keeps the visitor's `Host` and `User-Agent` headers and Cloudflare's forwarded headers, and adds no address of its own to `X-Forwarded-For`. With the settings above, the app works as it does anywhere else:

| What the app reads | Behind a tunnel | Why |
| --- | --- | --- |
| `request.clientIp()` | The visitor's address | Cloudflare adds the visitor's address to the end of `X-Forwarded-For`, after any value the visitor sent, and the app trusts the tunnel at `127.0.0.1` |
| `request.secure()`, `request.scheme()` | `true`, `"https"` | Cloudflare sets `X-Forwarded-Proto` to the scheme the visitor used, in place of any value the visitor sent |
| `request.host()` | `app.example.com` | The `Host` header, which `cloudflared` keeps |
| `request.port()` | `443` | The `https` scheme's port, since the scheme came from a trusted proxy |
| `request.url.full()` | `https://app.example.com/…` | Built from the scheme, host and port above |
| Links, redirects and auth mail | Built on `app.url` | Never on the request |
| The CSRF check | Passes for your own pages | The browser's `Origin` header is `https://app.example.com`, which matches `app.url` |
| HSTS | Sent, when it is on | The request resolves as secure |
| Event streams and `response.stream()` | Sent as they are written | `cloudflared` passes an event stream, and a response with no `Content-Length`, on to Cloudflare as each piece arrives |

Cloudflare also sends the visitor's address in its own `CF-Connecting-IP` header. The app does not read it, and behind a tunnel nothing needs to: the last address in `X-Forwarded-For` is the same one. Only the nginx set-up below uses it, because nginx, not Cloudflare, is the proxy that connects to the app there.

### nginx with a certificate you manage

```
browser ──HTTPS──▶ Cloudflare ──HTTPS, Full (strict)──▶ nginx on 443 ──HTTP on 127.0.0.1──▶ Voltis
```

Use this when nginx sits in front of the app anyway, or Cloudflare must reach the server on a public port. It takes more to get right than a tunnel: a certificate to keep, a firewall to keep in step with Cloudflare's addresses, and the visitor's address to pass on.

1. **Turn on Full (strict).** In Cloudflare's SSL/TLS settings, set the encryption mode to **Full (strict)**, and turn on **Always Use HTTPS**.
2. **Create an Origin CA certificate.** On Cloudflare's Origin Server page, under SSL/TLS, choose **Create Certificate**, let Cloudflare generate the private key, list your hostnames, choose how long the certificate lasts (up to 15 years), and choose the PEM format. Copy the certificate and the private key into two files: Cloudflare does not show the private key again once you leave the page. An Origin CA certificate is free and trusted only by Cloudflare, which is all this hop needs; a certificate from a public authority such as Let's Encrypt works too.
3. **Store them on the server,** with the private key readable by root only:

    ```bash
    sudo mkdir -p /etc/ssl/cloudflare
    sudo cp app.example.com.pem app.example.com.key /etc/ssl/cloudflare/
    sudo chmod 600 /etc/ssl/cloudflare/app.example.com.key
    ```

4. **Configure nginx** to serve the certificate, read the visitor's address from Cloudflare's `CF-Connecting-IP` header, and pass each request to the app:

    ```nginx
    server {
        listen 443 ssl;
        server_name app.example.com;

        ssl_certificate     /etc/ssl/cloudflare/app.example.com.pem;
        ssl_certificate_key /etc/ssl/cloudflare/app.example.com.key;

        # Read the visitor's address from CF-Connecting-IP, only on a
        # connection from Cloudflare. One line for each of Cloudflare's
        # ranges, IPv4 and IPv6, from https://www.cloudflare.com/ips/.
        set_real_ip_from 173.245.48.0/20;
        # …the rest of Cloudflare's ranges
        real_ip_header CF-Connecting-IP;

        location / {
            proxy_pass http://127.0.0.1:8080;
            proxy_http_version 1.1;
            proxy_set_header Host              $host;
            proxy_set_header X-Forwarded-For   $remote_addr;
            proxy_set_header X-Forwarded-Proto $scheme;
        }
    }
    ```

5. **Let only Cloudflare reach port 443.** Allow Cloudflare's address ranges, listed at [cloudflare.com/ips](https://www.cloudflare.com/ips/), in the server's firewall, and close port 80. Cloudflare's Authenticated Origin Pulls go further: Cloudflare presents a client certificate that nginx checks, so a connection that did not come through Cloudflare is refused even when the firewall lets it in.
6. **Replace the certificate before it expires.** An Origin CA certificate does not renew itself: note its end date, and create and install a new one in good time.

`X-Forwarded-For` is set to `$remote_addr` here, not `$proxy_add_x_forwarded_for` as in the plain nginx set-up. With `$proxy_add_x_forwarded_for`, nginx would add Cloudflare's own address after the visitor's, and the app, which trusts only `127.0.0.1`, would record Cloudflare's address as the visitor's. With `set_real_ip_from`, `$remote_addr` is the visitor's address on a connection from Cloudflare, and the connecting machine's own address on any other, so a visitor cannot choose the address the app records. Keep the ranges in step with Cloudflare's list. The `set_real_ip_from` and `real_ip_header` directives come from nginx's realip module, which the nginx packages of the common Linux distributions include.

With this in place, the app reads the same values as behind a tunnel: [What Voltis sees behind a tunnel](#what-voltis-sees-behind-a-tunnel).

### Cloudflare features that change your pages

Cloudflare can change an HTML page on its way to the browser, adding scripts of its own. Voltis's starter content security policy runs a script only when it comes from the app's own address or its tag carries the response's nonce, so some of those features need a change to the policy, in `config/http.ts`, and some do not work with it:

| Feature | What it does | With Voltis's starter policy |
| --- | --- | --- |
| Rocket Loader | Delays a page's JavaScript until the page has rendered: it rewrites the page's `<script>` tags and loads them through a script of its own. | Leave it off. Cloudflare's policy for it adds `ajax.cloudflare.com` to `script-src`, and it gains nothing here: the front end's scripts are modules, which a browser already runs after the page is parsed. |
| Email Address Obfuscation, part of Scrape Shield | Hides the email addresses in a page from scrapers: it replaces each with an encoded form, and adds a script that decodes them in the browser. | Turn it off. Cloudflare's policy for it adds `'unsafe-inline'` to `script-src`, which a browser ignores in a policy with a nonce, so visitors would see a placeholder in place of each address. |
| Bot protection that checks the visitor is a browser (JavaScript detections) | Adds scripts to a page that run the check. | Works as it is: Cloudflare reads the nonce from the `Content-Security-Policy` header and puts it on the scripts it adds. |
| Web Analytics, set up automatically | Adds a script that reports page views. | Add `https://static.cloudflareinsights.com` to `script-src` ([Web analytics](../frontend/web-analytics.md#cloudflare-web-analytics)). |
| Turnstile | The robot check a page shows on a form ([Authentication recipes](../auth/recipes.md#a-robot-check-on-the-public-forms)). | Add `https://challenges.cloudflare.com` to `script-src` and to a `frame-src` directive. |

A script the policy blocks is reported in the browser's console, and the page carries on without it. Cloudflare's own challenge pages are its responses, not the app's, so the app's policy does not apply to them.

### Things to know with Cloudflare in front

- **Turn HSTS on in one place:** in Voltis's `securityHeaders.hsts`, which works once the proxy is trusted, or in Cloudflare's own HSTS setting, not both.
- **CORS works as it does without Cloudflare.** Cloudflare passes the browser's `Origin` header and its preflight `OPTIONS` requests to the app, and the app's answers back, and it does not cache JSON by default, so another origin always gets the app's own answer ([CORS](../core-concepts/http/cors.md)).
- **Cloudflare's cache leaves the app's pages alone by default.** It caches files by their extension, such as scripts, styles and images, and not HTML or JSON, and never a response that sets a cookie or is marked `private` or `no-store`. A cache rule that ignores the origin's headers changes that, so never point one at routes in the web group ([Caching — Caching pages at a CDN](../core-concepts/http/caching.md#caching-pages-at-a-cdn)).
- **Uploads have Cloudflare's limit too.** Cloudflare refuses a request body larger than its plan allows (100 MB on the Free and Pro plans) before it reaches the app, so a route's `.maxBodySize()` above that has no effect ([Request size limits](../core-concepts/http/request-size-limits.md)).
- **Cloudflare waits up to 100 seconds for an answer,** and answers with a `524` error after that. Work that takes longer belongs in a stream or a queued job. An event stream's heartbeat, every 15 seconds by default, keeps a quiet stream sending well inside that time ([Server-sent events — Heartbeats](../core-concepts/http/server-sent-events.md#heartbeats)).

---

## Several apps on one server

One server can run more than one Voltis app. Each app runs as its own process from its own folder, and its `.env` sets its own `APP_PORT`, `APP_URL` and `TRUSTED_HOSTS`. The tunnel or nginx sends each hostname to its app's port:

```yaml
# /etc/cloudflared/config.yml, the ingress rules
ingress:
  - hostname: app.example.com
    service: http://127.0.0.1:8080
  - hostname: blog.example.com
    service: http://127.0.0.1:8081
  - service: http_status:404
```

With nginx, write one `server` block for each hostname, each with its own `proxy_pass`. Every other setting on this page applies to each app as it is.

---

## Checking it works

- **The request log shows visitors' addresses,** with `requests.includeIp` on in `config/logging.ts` ([Request logging — Logging the client IP](../logging/request-logging.md#logging-the-client-ip)). An address of `127.0.0.1`, or one of Cloudflare's, means `TRUSTED_PROXIES` or the proxy's `X-Forwarded-For` is wrong.
- **The server starts without the HSTS warning** when HSTS is on.
- **A response over HTTPS carries `Strict-Transport-Security`,** when HSTS is on:

    ```bash
    curl -sI https://app.example.com | grep -i strict-transport-security
    ```

- **The app does not answer from another machine** on its own port (`http://<server-address>:8080`), and, behind a tunnel, nothing answers on ports 80 and 443 of the server's address.

---

## Related

- [Trusted proxies and forwarded headers](../core-concepts/http/trusted-proxies.md) — how `TRUSTED_PROXIES` and the forwarded headers are read, and how the client's address is resolved from a chain of proxies.
- [Trusted hosts](../core-concepts/http/trusted-hosts.md) — the `TRUSTED_HOSTS` firewall, which refuses a request for a host you do not serve.
- [Security response headers](../core-concepts/http/security-headers.md) — HSTS, the content security policy, and the boot warning when HSTS can never be sent.
- [HTTP server](../servers/http.md) — `app.hostname` and `app.port`, and the timeouts behind a proxy for streams.
- [Config and env in production](./config-and-env-in-production.md) — the deployment checklist this page's settings belong to.
- [Caching](../core-concepts/http/caching.md) — what the framework keeps out of shared caches, and caching pages at a CDN.
- [Web analytics](../frontend/web-analytics.md) — Cloudflare Web Analytics, and the content security policy entry it needs.
