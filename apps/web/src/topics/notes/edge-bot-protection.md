# Edge Security: Bot Challenges and CSRF Tokens

> 💡 **TL;DR**: When you copy a request from Chrome and replay it in Postman, two layers can stop it. First the **edge**: the CDN (content delivery network) server in front of the site checks whether the client is a real browser. It looks at how the client opened its TLS (Transport Layer Security, the "S" in HTTPS) connection, at the IP address, and at a **cf_clearance** cookie that a browser earns by passing a **challenge**. Then the **app**: a **session cookie** says who you are, and for anything that changes data, a **CSRF token** (cross-site request forgery token) proves the request came from the app's own page. Edge checks stop scripts. CSRF tokens stop other websites using your cookies. You need both, and both are free to add.

## At a glance

| Layer | Question it asks | What it checks | What it stops | Free option |
| --- | --- | --- | --- | --- |
| Edge: firewall and rate limits | "Is this traffic allowed at all?" | IP address reputation, request patterns, rules | Floods, known bad networks, password guessing | Cloudflare Free plan |
| Edge: bot detection and challenges | "Is this a real browser?" | TLS handshake, headers, behaviour, a `cf_clearance` cookie | Scrapers, scripts, replayed requests | Bot Fight Mode |
| Form check (Turnstile) | "Did a human fill in this form?" | A one-time token from an invisible widget | Spam sign-ups, credential stuffing | Turnstile, up to 20 widgets |
| App: session | "Who is this?" | The session cookie | Anyone not signed in | Built into every framework |
| App: CSRF token | "Did our own page send this?" | A secret token in a header | Other websites using your cookies | Built into most frameworks |

## What an edge server is, and why it guards the door

An **edge server** is a CDN server placed close to users. When a site is "behind" a CDN such as Cloudflare, DNS (the Domain Name System) points the site's name at the CDN, so every request reaches an edge server first. The edge then forwards the request to your own server, the **origin**, or answers by itself.

The [CDN topic](/?topic=cdn&read) covers the caching side. This note is about the other job: **deciding which requests deserve to reach the origin at all**. Because the edge sees every request before your code does, it can:

- block traffic from addresses known for attacks;
- apply firewall rules, a WAF (web application firewall: rules that recognize attacks such as SQL injection in a request);
- rate-limit, for example 5 login attempts per 10 seconds from one IP address;
- **challenge** clients that look automated.

Without an edge, all of that lands on your origin. A flood of 50k requests a second reaches your app, and your app has to decide, request by request, while it is drowning.

## Bot challenges and the cf_clearance cookie

A **challenge** is a page the edge sends instead of your content, to find out whether a real browser is on the other end. Most are invisible: the page runs JavaScript that probes the browser for a moment, then reloads. Some show a checkbox. A script that doesn't run JavaScript, like `curl` or Python's `requests`, can't pass it.

When a browser passes, Cloudflare sets a **cf_clearance** cookie. That cookie tells the edge "this visitor already passed", so the browser isn't challenged on every request. By default the cookie lasts **30 minutes**; Cloudflare recommends a setting between 15 and 45 minutes (the **Challenge Passage** setting). Cloudflare's bot products also set a `__cf_bm` cookie, used by Bot Fight Mode and Bot Management.

| Step | What happens | What the browser holds |
| --- | --- | --- |
| 1 | First visit; the edge's rules say "challenge" | Nothing yet |
| 2 | The edge returns a challenge page: `403`, header `cf-mitigated: challenge`, title "Just a moment..." | Nothing |
| 3 | Chrome runs the challenge's JavaScript and passes | — |
| 4 | The edge sets `cf_clearance`, and the page reloads | `cf_clearance` (30 minutes) |
| 5 | Later requests carry the cookie and go straight through | `cf_clearance` |
| 6 | After 30 minutes, the next risky request is challenged again | A new `cf_clearance` |

**Why can't you just copy the cookie?** In practice, a clearance only works for the same client that earned it. People who try to reuse one report that it needs the same IP address and the same User-Agent (the header that names the browser), and the edge also compares the TLS handshake (next section). Change the program, and the cookie no longer matches the client presenting it.

## TLS fingerprinting: how the edge knows Postman isn't Chrome

Before any HTTP is sent, the client opens a TLS connection. Its first message, the **ClientHello**, lists the TLS versions it supports, the ciphers (encryption methods) it prefers and in which order, and the extensions it wants. Chrome, Firefox, Postman (built on Node.js), Python and `curl` each build this message differently, because they use different TLS libraries.

A **TLS fingerprint** is a short hash of that ClientHello. **JA3** (a fingerprint method named after its three authors' initials), introduced by Salesforce researchers in 2017, hashes it; **JA4** is its newer replacement, which also works with QUIC (the transport under HTTP/3). The same software produces the same fingerprint wherever it connects.

| Client | User-Agent header says | TLS fingerprint says | The edge concludes |
| --- | --- | --- | --- |
| Chrome | Chrome | Chrome | Consistent: probably a browser |
| Postman, with headers copied from Chrome | Chrome | Postman / Node.js | Lying about who it is: probably automated |
| Python `requests` | `python-requests/2.32` | OpenSSL / Python | Honest, but a script |

That mismatch is the main reason a perfect copy of the headers and cookies still fails: **the headers can be copied, but the handshake belongs to the program that sends it.** The edge combines the fingerprint with other signals (the IP address's history, how fast requests arrive, whether JavaScript ran) into a bot score.

On Cloudflare, the raw JA3 and JA4 fields for your own rules are part of Enterprise Bot Management. Cloudflare uses fingerprinting internally in its DDoS (distributed denial-of-service) protection, firewall and bot products, which is what affects your replayed request on any plan.

## Follow one request: the copied curl

You open the shop in Chrome, sign in, and place an order. In DevTools you right-click that request → **Copy as cURL**, then import it into Postman and send it again.

| Step | Layer | What it sees | Result |
| --- | --- | --- | --- |
| 1 | Postman | Sends the same URL, method, headers (User-Agent: Chrome, `X-CSRF-Token`) and cookies (`cf_clearance`, `session`) | — |
| 2 | Edge: TLS | A Node.js ClientHello, though the User-Agent claims Chrome | Suspicious |
| 3 | Edge: clearance | A `cf_clearance` earned by Chrome, now presented by a different client | Not trusted |
| 4 | Edge: decision | Bot score high on a path with a challenge rule | `403`, `cf-mitigated: challenge` |
| 5 | Postman | Shows an HTML page titled "Just a moment..." | Can't run the challenge |
| 6 | Origin | Never sees the request | — |

Now switch the edge check off (or call a site without one). Steps 2 to 4 disappear, the app sees a valid session cookie and a matching CSRF token, and the copied request **works**, until the session expires or you sign out. That's the important lesson: **the session cookie is the real credential.** Anyone holding it is you. That's why session cookies are `HttpOnly` (JavaScript can't read them) and `Secure` (HTTPS only).

## The app's layer: sessions

When you sign in, the server creates a **session**: a record in a store such as Redis, keyed by a long random ID, which it sends to the browser as a cookie:

```http
Set-Cookie: session=s_9f2c…; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=1800
```

- `HttpOnly`: page scripts can't read it, so an injected script can't steal it.
- `Secure`: sent only over HTTPS.
- `SameSite=Lax`: explained below; it's the browser's built-in CSRF defence.
- `Max-Age=1800`: 1,800 seconds, so 30 minutes.

The browser then attaches the cookie to **every** request to that site, automatically. That convenience is exactly what CSRF abuses. (The [Authentication topic](/?topic=authentication&read) compares sessions with JWTs (JSON Web Tokens).)

## CSRF: what the attack is

**CSRF** (cross-site request forgery) is when another website makes your browser send a request to a site you're signed in to. The browser attaches your cookies, so the site thinks you sent it.

Asha is signed in to `shop.example`. She opens a page on `free-prizes.example`, which contains:

```html
<form action="https://shop.example/api/orders" method="POST" id="f">
  <input type="hidden" name="productId" value="7">
  <input type="hidden" name="quantity" value="10">
</form>
<script>document.getElementById('f').submit()</script>
```

| Step | What happens |
| --- | --- |
| 1 | The evil page submits the form to `shop.example`, from Asha's browser |
| 2 | If the session cookie allows cross-site use, the browser attaches it |
| 3 | `shop.example` sees a valid session for Asha |
| 4 | Without a CSRF check, it places an order for 10 units in her name |

Note what the attacker **can't** do: read the response. The browser's **same-origin policy** keeps one site from reading another site's pages and responses. CSRF is a *blind* attack: it can make requests happen, not see their answers. So it targets actions that change data: orders, transfers, changing an email address or a password.

Note also that **the edge doesn't help here**: the forged request comes from Asha's real Chrome, with a real fingerprint and a valid `cf_clearance`.

## Stopping CSRF

### 1. The CSRF token (synchronizer token)

The server creates a random secret per session (32 random bytes, encoded) and puts it in its own pages, or returns it from an endpoint like `GET /api/csrf`. Every request that changes data must send it back, usually in a header:

```http
POST /api/orders
Cookie: session=s_9f2c…
X-CSRF-Token: b71e02…
```

The server compares the header with the token stored in the session. The evil page can make the browser send the cookie, but it **can't read** the token from `shop.example` (same-origin policy), so its forged request arrives without it and gets `403`.

Reads (`GET`) are skipped, which is safe only if `GET` never changes data. That's a rule worth saying in interviews: **never change state on `GET`**, or an `<img src="…">` on any page becomes an attack.

### 2. The double-submit cookie

For apps that don't keep server sessions: the server sets the token in a cookie the page **can** read (not `HttpOnly`), and the page copies it into a header. An evil site can make the browser *send* that cookie, but can't *read* it to copy into the header, so the two match only for your own pages.

This is what you saw in the Instahyre code: Django's `csrftoken` cookie, sent back as the `x-csrftoken` header. Spring Security's version is the `XSRF-TOKEN` cookie and `X-XSRF-TOKEN` header. A plain double-submit cookie can be weakened if an attacker controls a subdomain that can set cookies, so frameworks sign the token with a server secret (a signed double-submit cookie).

### 3. SameSite cookies

| `SameSite` value | Cookie sent on cross-site requests? | Effect on CSRF |
| --- | --- | --- |
| `Strict` | Never | Strongest; but following a link from another site arrives signed out |
| `Lax` | Only on top-level `GET` navigations (clicking a link) | Blocks cross-site `POST` forms and background `fetch` calls: stops most CSRF |
| `None` (must be `Secure`) | Always | No protection; needed for cross-site embeds and some SSO (single sign-on) flows |

Chrome treats a cookie with no `SameSite` attribute as `Lax`. `Lax` stops most CSRF, but not all: a `GET` that changes data still works, and "same-site" includes your subdomains, so a hacked `blog.shop.example` can still forge requests. OWASP (the Open Worldwide Application Security Project) recommends tokens as the main defence, with `SameSite` as a second line.

### 4. Check Origin

Browsers send an `Origin` header on cross-site `POST` requests. Refusing `POST` requests whose `Origin` isn't your own site is a cheap extra check.

### CSRF, CORS and XSS are different things

| | CSRF | CORS | XSS |
| --- | --- | --- | --- |
| What it is | An attack: another site **sends** requests with your cookies | A browser rule: lets a server **allow** other sites to **read** its responses | An attack: the attacker's script runs **inside** your site |
| Defence | Tokens, `SameSite`, `Origin` checks | Configure only the origins you trust | Escape output, Content Security Policy |
| Relationship | CORS does **not** stop CSRF: a cross-site form `POST` is sent before CORS is even considered | — | XSS **defeats** CSRF tokens: a script on your page can read the token |

**CORS** (cross-origin resource sharing) is easy to confuse with CSRF, so interviewers ask. CORS only controls whether a page from another origin may *read* a response (and may send some non-simple requests). A simple cross-site form `POST` goes out anyway, which is why you still need CSRF tokens. **XSS** (cross-site scripting) is worse than CSRF: once an attacker's script runs on your own page, it can read the CSRF token and do anything the user can.

## Turnstile: a human check for your forms

**Turnstile** is Cloudflare's free replacement for CAPTCHAs (those "click every traffic light" puzzles): usually invisible, sometimes a checkbox. It works on any site, even one that isn't behind Cloudflare.

1. Create a widget in the Cloudflare dashboard. You get a public **sitekey** for the page and a private **secret key** for your server.
2. Add the widget to the form. When it passes, it puts a token (up to 2,048 characters) in a hidden field, `cf-turnstile-response`.
3. Your server sends that token, with the secret, to the **Siteverify** API (`POST https://challenges.cloudflare.com/turnstile/v0/siteverify`) and accepts the form only if it answers `"success": true`.

```html
<form method="POST" action="/signup">
  <input name="email" type="email" required>
  <div class="cf-turnstile" data-sitekey="0x4AAAAAAA…"></div>
  <button>Sign up</button>
</form>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
```

- **The server check is the protection.** The widget alone does nothing: a bot can post any string as the token. Skip Siteverify, and you've added a decoration.
- A token lasts **300 seconds** (5 minutes) and works **once**; a reused or expired token fails with `timeout-or-duplicate`. A user who leaves the form open for 6 minutes needs a fresh token: reset the widget.
- Also check the `hostname` in the answer, so a token made on another site isn't accepted.
- The Free plan allows up to 20 widgets.

## Adding all of this to your own app, for free

| Step | How | Cost | Notes |
| --- | --- | --- | --- |
| 1. Put the domain behind Cloudflare | Add the site to a free account; change your domain's nameservers to Cloudflare's; turn on the orange-cloud proxy | Free | Needs a domain you own. A `*.github.io` address can't be moved behind it |
| 2. Turn on Bot Fight Mode | Security settings → Bot traffic → Bot fight mode | Free | Challenges known bot patterns. It can block API clients and webhooks too: test them |
| 3. Rate-limit risky paths | A rate-limiting rule: `/login`, 5 requests per 10 seconds per IP | Free (one rule on the Free plan) | Free plans count by IP over 10 seconds |
| 4. Turnstile on login, sign-up, reset and contact forms | Widget + Siteverify on the server | Free (up to 20 widgets) | Works without moving your domain |
| 5. CSRF protection in the app | The framework's own: Spring Security (on by default), Django, Rails; in Express, a maintained middleware or the code in this topic | Free | Needed whenever cookies authenticate writes |
| 6. Lock the origin | Accept traffic only from the CDN's IP ranges | Free | Otherwise attackers skip the edge entirely |
| 7. Rate limits inside the app too | Per user and per IP, in Redis ([Rate Limiter](/?topic=rate-limiter&read)) | Free | Catches abuse from signed-in users the edge can't judge |

Here is a CSRF middleware for Express that uses the synchronizer token. It creates one token per session and checks it on every request that isn't a read:

```javascript
import crypto from 'node:crypto'

export function issueCsrfToken(req) {
  req.session.csrf ??= crypto.randomBytes(32).toString('base64url')
  return req.session.csrf
}

export function requireCsrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next()
  const sent = Buffer.from(req.get('X-CSRF-Token') ?? '')
  const expected = Buffer.from(req.session.csrf ?? '')
  if (expected.length === 0 || sent.length !== expected.length || !crypto.timingSafeEqual(sent, expected)) {
    return res.status(403).json({ error: 'CSRF token missing or wrong' })
  }
  next()
}
```

`crypto.randomBytes(32)` gives 256 random bits: far too many to guess. `timingSafeEqual` takes the same time whether the first byte or the last byte differs, so an attacker can't learn the token by timing the answers.

## What it costs and where it stops

- **False positives.** Real users on VPNs (virtual private networks), office networks or shared mobile IP addresses get challenged more often. Challenge risky actions, not every page view.
- **Your own automation gets caught too:** API clients, webhooks from payment providers, uptime monitors. Give them separate paths or hostnames with no challenge, and authenticate them with API keys or signatures instead.
- **Determined bots adapt:** they drive real browsers, imitate fingerprints and rotate residential IP addresses. Edge checks raise the cost of abuse; they don't make it impossible. Add rate limits and business rules (one coupon per account) in the app.
- **APIs for apps and partners** shouldn't use cookies or browser challenges at all: they send an `Authorization` header with an API key or OAuth token. Because the browser never attaches that header by itself, those APIs don't need CSRF tokens.
- **A bypassed edge protects nothing.** If the origin's real address leaks and it accepts direct traffic, every edge rule is skipped.
- **XSS defeats CSRF tokens**, so CSRF protection assumes you've also prevented XSS.

## How to choose

| Situation | Use |
| --- | --- |
| Public website with forms (login, sign-up, contact) | Edge proxy with bot protection, Turnstile on the forms, CSRF tokens in the app |
| Single-page app using cookies to call its own API | CSRF tokens (double-submit, header), `SameSite=Lax`, `Origin` check |
| Single-page app sending a bearer token in a header, no cookies | No CSRF tokens needed; protect the token from XSS instead |
| Mobile app or partner API | API keys or OAuth tokens, rate limits per key; no browser challenges |
| Scraping of public pages is hurting you | Bot Fight Mode or Bot Management, rate limits, caching so scrapers cost you little |
| Credential stuffing on login | Turnstile, a login rate limit per IP and per account, breached-password checks |
| Site on `github.io` | Turnstile on forms works; edge bot protection needs your own domain |

## ⚠️ Critical Mistakes

1. **Adding the Turnstile widget but never calling Siteverify.** The widget alone protects nothing: bots post any string as the token.
2. **Changing data on `GET`.** `GET /api/delete-account` can be triggered by an image tag on any page, and CSRF tokens usually skip `GET`.
3. **Relying on CORS to stop CSRF.** CORS controls who can read responses; a cross-site form `POST` is sent anyway.
4. **Thinking the edge stops CSRF.** Forged requests come from the victim's real browser and pass every bot check.
5. **Putting the CSRF token in a cookie only.** The cookie is sent automatically; the protection comes from the page copying it into a header or form field, which other sites can't do.
6. **Session cookies without `HttpOnly`, `Secure` and `SameSite`.** One XSS bug or one HTTP page then leaks every session.
7. **Leaving the origin open to the internet.** Attackers find its address and go around the edge.
8. **Challenging your own webhooks and API clients.** Payment callbacks start failing silently. Give machine traffic its own path and authentication.
9. **Comparing tokens with `===`.** Use a constant-time comparison (`timingSafeEqual`) for secrets.

## Interview Q&As

**Q: CSRF and CORS** ([Razorpay, PracHub](https://prachub.com/interview-experiences/razorpay-principal-software-engineer-interview-with-frontend-security-and-design-1987), asked in a frontend fundamentals round about the candidate's work)

A: CSRF is an attack: another site makes the victim's browser send a state-changing request to your site, and the browser attaches the victim's cookies, so your server thinks the victim sent it. CORS is a browser rule, not a defence against that: it decides whether a page from another origin may *read* your responses, and preflights some non-simple requests. A plain cross-site form `POST` goes out regardless of CORS. So defend CSRF with tokens (synchronizer or double-submit, sent in a header), `SameSite=Lax` cookies and an `Origin` check, and configure CORS separately to allow only trusted origins, never `*` with credentials. Say this in the interview: "CORS controls who can read; CSRF tokens control who can write."

**Q: Design bot detection and evaluate trade-offs** ([Meta, PracHub](https://prachub.com/interview-questions/design-bot-detection-and-evaluate-trade-offs), asked for comment activity in a data scientist onsite; the same layers apply to web traffic)

A: Layer it, cheapest first. At the edge: IP reputation, firewall rules, rate limits, and client fingerprints (TLS handshake, headers, whether JavaScript runs) that catch scripts before they reach the app. On risky actions: an invisible challenge such as Turnstile. In the app: behaviour over time (posting speed, account age, repeated text, many accounts from one device) feeding a score, with actions graded by score: allow, challenge, limit, block, or send to human review. Evaluate with precision at high recall on labelled data, run new rules in shadow mode first, and watch false positives on real users, because bots adapt and a too-strict rule blocks customers. Say this in the interview: "No single signal is trusted; each layer raises the bot's cost, and challenges are reserved for risky actions so real users rarely see them."

**Q: Web Crawler Detector** ([Amazon, LeetCode Discuss](https://leetcode.com/discuss/post/548816/Amazon-or-System-Design-or-Web-Crawler-Detector/), a system design round at Amazon Bangalore)

A: Collect request logs at the edge or load balancer (IP address, User-Agent, TLS fingerprint, path, timing, cookies). Stream them into per-client counters over sliding windows: requests per minute, distinct pages, error rate, share of requests that load images and scripts, whether challenge cookies are present. Allow verified good crawlers (search engines, confirmed by reverse DNS). Score each client with rules first and a model later, and act at the edge: challenge, rate-limit or block, with expiry so mistakes heal. Store decisions in a fast key-value store that edge servers read. Say this in the interview: "Detect from behaviour over a window, not one request, and enforce at the edge so crawlers never reach the origin."

**Q: Why does a request copied from the browser fail in Postman?**

A: Because the edge checks more than headers and cookies. Postman's TLS handshake differs from Chrome's, so a request claiming to be Chrome is caught by the fingerprint, and the `cf_clearance` cookie was earned by a different client, so the edge answers with a challenge page (`403`, `cf-mitigated: challenge`) that Postman can't solve. Without the edge, the copied session cookie and CSRF token would work, because the session cookie is the real credential.

**Q: Does `SameSite=Lax` make CSRF tokens unnecessary?**

A: It stops most attacks, because the browser no longer sends the cookie on cross-site `POST` forms or background requests. But it still allows top-level `GET` navigations, treats your subdomains as the same site, and depends on the browser. Keep tokens as the main defence and `SameSite` as a second line, which is what OWASP recommends.

**Q: Does an API that mobile apps call with a bearer token need CSRF protection?**

A: No. CSRF exists because browsers attach cookies automatically. A token in an `Authorization` header is only sent when your own code adds it, so another site can't make the browser send it. Protect that token from theft and XSS instead, and rate-limit per key.

**Q: What breaks if an attacker finds your origin server's IP address?**

A: Every edge protection: bot checks, firewall rules, rate limits and DDoS absorption, because they can send traffic straight to the origin. Allow only the CDN's IP ranges at the origin's firewall or security group, or use a tunnel so the origin has no public address at all.

**Q: How would you test your CSRF protection?**

A: Write a test that sends a `POST` with a valid session cookie but no token (expect `403`), one with a wrong token (`403`), and one with the right token (`201`). Then build a page on another origin with an auto-submitting form against your staging site, and confirm the browser either doesn't send the cookie (`SameSite`) or the server refuses it.

## Related topics

- [CDN: Content Delivery Network](/?topic=cdn&read): the caching side of the edge
- [Authentication](/?topic=authentication&read): sessions, JWTs, OAuth and cookie settings
- [Rate Limiter](/?topic=rate-limiter&read): limits inside your own app
- [API Gateway](/?topic=api-gateway&read): keys, limits and routing for APIs
- [Load Balancer](/?topic=load-balancer&read): what sits behind the edge

## Sources

- [Cloudflare: Challenge Passage (cf_clearance lifetime)](https://developers.cloudflare.com/fundamentals/security/challenge-passage/)
- [Cloudflare: Clearance](https://developers.cloudflare.com/cloudflare-challenges/concepts/clearance/)
- [Cloudflare: Cookies (cf_clearance, __cf_bm)](https://developers.cloudflare.com/fundamentals/reference/policies-compliances/cloudflare-cookies/)
- [Cloudflare: JA3/JA4 fingerprint](https://developers.cloudflare.com/bots/additional-configurations/ja3-ja4-fingerprint/)
- [Cloudflare blog: JA4 Signals](https://blog.cloudflare.com/ja4-signals/)
- [Cloudflare: Turnstile server-side validation](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)
- [Cloudflare: Turnstile plans](https://developers.cloudflare.com/turnstile/plans/)
- [Cloudflare: Bot solutions on the Free plan](https://developers.cloudflare.com/bots/plans/free/)
- [Cloudflare: Protect sensitive forms (rate limiting on Free plans)](https://developers.cloudflare.com/use-cases/solutions/protect-sensitive-forms-fraud-abuse/)
- [OWASP: Cross-Site Request Forgery Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- [PortSwigger Web Security Academy: CSRF](https://portswigger.net/web-security/csrf)

## Why This Matters

Every backend you ship sits on the internet next to bots, scrapers and other people's websites. Knowing the two layers, an edge that asks "is this a real browser?" and an app that asks "is this our signed-in user, on our own page?", explains everyday puzzles like the copied curl that fails, and answers the security questions product companies ask in frontend and backend rounds. And all of it can be added to your own projects for free: a domain behind Cloudflare, Turnstile on the forms, and CSRF tokens in the app.
