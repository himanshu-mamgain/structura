# Authentication: Sessions, JWT and OAuth

> 💡 **TL;DR**: **Authentication** means proving who you are, such as with a password. HTTP forgets you after every request, so after you sign in the app must **recognise you again** on the next call. There are three common ways. A **session** keeps your data on the server and gives your browser a random id. A **JWT** (JSON Web Token) is a token with signed data inside, so any server can check it alone. **OAuth** lets another company, like Google, prove who you are, so your app never sees the password. Each way trades control against speed, and most real apps mix them.

## What authentication is, and what you would do without it

**Authentication** answers one question: "who is this?" It is different from **authorization**, which answers "what may this person do?" (see the [Role-Based Access Control](/?topic=rbac&read) topic). You always do authentication first, because you cannot decide what someone may do until you know who they are.

HTTP is **stateless**: each request arrives alone, with no memory of the one before. So without a plan, the learner would have to type the password on every single page. The plan is to prove yourself once, then get a small **credential** (a thing that stands for "I already signed in") that the browser sends automatically with each request. The three designs below differ in what that credential is and who checks it.

## At a glance

| | Session cookie | JWT access + refresh token | Sign in with Google (OAuth) |
|---|---|---|---|
| What the browser holds | A random id, such as 32 hex characters | A signed token of about 240 characters, plus a refresh token | Nothing from Google: our app starts its own session after Google says yes |
| Where the user's data lives | On our server, in Redis | Inside the token (claims) | At Google, and our own user table |
| How a request is checked | One Redis lookup | Recompute the signature, no lookup | Same as the session we start afterwards |
| Log out right now | Yes, delete the session | No: valid until it expires (about 15 minutes) | Yes, if we use a session |
| Who sees the password | Us | Us | Google only |
| Main risk | Session store down means nobody can be recognised | A stolen token works until it expires | Mistakes in the redirect checks |

## How a session works

A **session** is a record the server keeps about one signed-in person. The browser holds only a **session id**: a long random number that is the key to that record.

1. The learner sends an email and password. The server checks them.
2. The server makes a 128-bit random id (16 bytes, which is 32 hex characters, so there are 2^128 possible ids and nobody can guess one).
3. It saves `sess:<id>` in **Redis** (a very fast in-memory database) with the user's id, and a TTL (time to live: the number of seconds before Redis deletes the key by itself). Our example uses 7 days, which is 7 × 86,400 = 604,800 seconds.
4. It sends the id back in a **cookie** (a small value the browser stores and sends with every later request to the same site).
5. On every request, the API reads the cookie and asks Redis who it belongs to. A hit means "signed in as u_8841". A miss means "sign in again".

```http
Set-Cookie: sid=a56c25807bd2b22ffb1810bd79b3c6e5; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800
```

This line is the server telling the browser to keep a cookie. The flags matter:

- `HttpOnly`: JavaScript on the page cannot read the cookie. If an attacker injects a script into the page, known as an XSS (cross-site scripting) attack, it still cannot steal the id.
- `Secure`: the browser sends it only over HTTPS.
- `SameSite=Lax`: the browser does not attach it to most requests started by other sites. This stops most **CSRF** (cross-site request forgery: another site tricking your browser into sending a request that carries your cookie).
- `Max-Age=604800`: keep it for 604,800 seconds, the same 7 days.

**What it costs:** one Redis lookup per request. A lookup takes well under 1 ms, and 1 million sessions of about 500 bytes each use only 500 MB. **Where it stops:** every API server must reach the same store, and if Redis is down nobody is recognised. Run a replica.

**The big strength:** the server owns the truth. Delete the key and the session is dead at once. That is how "log out", "sign out everywhere" and "we think this account was hacked" work.

## How a JWT works

A **JWT** (JSON Web Token, said "jot") is a string of three parts joined by dots. Here is a real one our example signs (it is 240 characters long):

```
eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJodHRwczovL2F1dGguc2hvcC5leGFtcGxlIiwiYXVkIjoic2hvcC1hcGkiLCJzdWIiOiJ1Xzg4NDEiLCJyb2xlIjoiY3VzdG9tZXIiLCJpYXQiOjE3NzM0ODA0MTMsImV4cCI6MTc3MzQ4MTMxM30.yns0sLOfUHOAgrxvtvjsV1x2p7cvtWB9yACuvrOHqbw
```

| Part | What it is | Decoded |
|---|---|---|
| Header | Which signing method the token uses | `{"alg":"HS256","typ":"JWT"}` |
| Payload | The **claims**: facts about the user and the token | `{"iss":"https://auth.shop.example","aud":"shop-api","sub":"u_8841","role":"customer","iat":1773480413,"exp":1773481313}` |
| Signature | A hash that proves the first two parts were not changed | 43 characters |

The first two parts are only **base64url** text (a way to write bytes using letters, digits, `-` and `_`). **Anyone can read them.** Never put a password or private data in a JWT. Reading is allowed; changing is not, because of the third part.

The signature is an **HMAC** (hash-based message authentication code: a hash that also mixes in a secret key). `HS256` means HMAC with the **SHA-256** hash (a function that turns any input into 32 bytes). The server computes `base64url(HMAC-SHA256(secret, header + "." + payload))`. Change one letter of the payload and the signature no longer matches, so a forged token fails. Without the secret nobody can make a matching signature.

The claims in the payload:

| Claim | Meaning | In our example |
|---|---|---|
| `iss` | **Issuer**: who made the token | `https://auth.shop.example` |
| `aud` | **Audience**: who the token is for | `shop-api` |
| `sub` | **Subject**: the user | `u_8841` |
| `iat` | **Issued at**: Unix time in seconds (seconds since 1 January 1970 UTC) | 1773480413, which is 09:26:53 UTC |
| `exp` | **Expiry**: after this time the token is refused | 1773481313 = iat + 900 |

The access token lasts 900 seconds (15 minutes), so `exp` is `iat` + 900.

**How a request is checked:** the API recomputes the signature with the key and compares it. It then checks `exp`, `iss` and `aud`. It calls no database and no other service, so any number of API servers can do it alone. That is the **stateless** idea.

**Which key:** the example uses one shared secret (`HS256`), so every service that can check tokens can also make them. In production use **RS256** or **ES256** (the same idea with a private/public key pair): the Auth Service signs with the private key, and the APIs hold only the public key, published as a **JWKS** (JSON Web Key Set: a list of public keys at a fixed address).

**What it costs, and where it stops:** you cannot cancel a JWT. Nothing on a server says "this one is dead", so a stolen token works until `exp`. The next section shows how to live with that.

## Access tokens and refresh tokens

To make theft cheap to survive, use two tokens:

| | Access token | Refresh token |
|---|---|---|
| Life | 900 s (15 minutes) | 2,592,000 s (30 days = 30 × 86,400) |
| Form | JWT, checked with no lookup | 256 random bits (64 hex characters), looked up in a table |
| Sent to | Every API call, in the `Authorization: Bearer` header | Only `/refresh`, in an HttpOnly cookie |
| If stolen | Works for at most 15 minutes | Detected and cancelled (see rotation below) |

When the access token expires, the app calls `/refresh`. The Auth Service uses **rotation**: every refresh token can be used once. It marks the old one used and returns a new access token and a new refresh token. Both belong to one **family**. If a used token ever comes back, two parties hold copies, so the server deletes the whole family and the learner signs in again.

Store only a **hash** of the refresh token (its SHA-256), like a password. A copy of the table then gives a thief nothing to use.

**The numbers:** with 1 million active users, each refreshing every 900 s, the Auth Service takes 1,000,000 ÷ 900 ≈ 1,111 refresh calls a second. The API still handles 20k requests a second with no lookups at all.

### Follow one example: a logout and a thief

Asha signs in at 09:26:53 UTC. A thief copies her access token. Four minutes later (09:30:53) she logs out.

| Time | What happens | With a session | With a JWT |
|---|---|---|---|
| 09:26:53 | Asha signs in | Redis key made, 7-day life | Access token (15 min) and refresh token made |
| 09:30:53 | Asha logs out | Key deleted | Refresh token deleted |
| 09:31:23 | Thief replays the stolen credential | Redis miss: 401, refused | Signature and `exp` fine: 200, accepted |
| 09:41:53 | Token's `exp` passes | Not needed | Thief refused for good (900 s − 240 s = 660 s, or 11 minutes, of extra access) |
| Any time | Thief tries `/refresh` | Not applicable | Refused: the refresh token was deleted |

A JWT trades control for speed. To shrink the 11-minute gap you can shorten the lifetime (5 minutes means 5 times more refresh calls), or keep a small **denylist** (a list of token ids, the `jti` claim, that were cancelled) and check it on each request. A denylist brings back a lookup per request, but it is small and only lives as long as the token lifetime.

## Passwords: store them so a leak is survivable

Never store a password, and never log one. Store a **slow salted hash**.

- A **hash** turns the password into a fixed-size fingerprint you cannot turn back.
- A **salt** is a random value stored with the hash, so two users with the same password get different hashes, and an attacker cannot use one ready-made table of hashes for everybody.
- **Slow on purpose:** SHA-256 can check billions of guesses a second on a graphics card, which is far too fast for passwords. **bcrypt** (and scrypt and Argon2) repeats its work many times. Cost 12 means 2^12 = 4,096 rounds, about 0.25 s on one CPU core (measure on your own hardware). A user waits 0.25 s once; an attacker with a stolen table pays 0.25 s per guess.

A bcrypt value is 60 characters: `$2b$12$` (version and cost, 7 characters), then the salt (22 characters) and the hash (31 characters).

**The cost:** at a sign-in peak of about 230 a second (2 million users ÷ 86,400 s ≈ 23 a second, times 10 for the peak), 230 × 0.25 s ≈ 58 cores busy. Hashing is the most expensive part of sign-in, so rate limit it.

**Two small rules that leak less:**

- Answer "Invalid email or password" for both a wrong email and a wrong password, so attackers cannot learn which emails have accounts.
- Run the hash comparison even when the email is unknown, so the time taken does not give it away.

## Rate limiting sign-in

A thief with a list of common passwords tries them on your form. Count tries per email **and** per IP address, and refuse after 5 a minute with HTTP 429 and a `Retry-After` header. At 5 tries a minute, 10,000 guesses take 10,000 ÷ 5 = 2,000 minutes (about 33 hours) for one account. See the [Rate Limiter](/?topic=rate-limiter&read) topic for the counters. Also watch for **credential stuffing**: bots trying email and password pairs leaked from other sites. Defences are a **CAPTCHA** (a puzzle that is easy for people and hard for bots), checking new passwords against lists of leaked ones, and **2FA** (two-factor authentication: a second proof, such as a code from an app).

## Sign in with Google: OAuth and OpenID Connect

**OAuth 2.0** (open authorization) is a standard that lets one site act with another site's permission without sharing a password. **OpenID Connect** (OIDC) adds to it a standard way to learn who the person is. Together they power "Sign in with Google". Google is the **identity provider**: the company that proves who you are. Our app is the **client**.

**Why use it:** the learner has one strong password and 2FA at Google, and we never store or leak a password. **What it costs:** a dependency on Google, and more steps to get right.

The **authorization code flow with PKCE** (proof key for code exchange, said "pixie"):

1. The app makes a random `state` and a random `code_verifier`, keeps both, and redirects the browser to Google with `state` and a `code_challenge`. The challenge is `base64url(SHA-256(code_verifier))`. For the verifier `dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk` it is `E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM` (the example in the PKCE standard).
2. The learner signs in at Google. We never see the password.
3. Google redirects back to our callback with a one-time `code` and the same `state`.
4. The app checks the `state` equals the one it kept. This proves the login began in this browser, which stops CSRF on the callback.
5. The app's server calls Google directly (not through the browser) with the `code` and the `code_verifier`. Google hashes the verifier and checks it equals the challenge. A thief who stole the `code` from the redirect cannot finish without the verifier.
6. Google returns an **ID token**: a JWT that says who signed in. The app checks its signature with Google's public keys, and checks `iss` (Google), `aud` (our client id) and `exp`.
7. The app finds the user by `(provider, sub)`. The `sub` is Google's permanent id for the person. Do not use the email as the key, because emails can change and can be reused.
8. The app starts **its own session** (or its own tokens), exactly as with a password. From now on Google is not involved.

## How to choose: session, JWT or Google

| Situation | Choose | Why |
|---|---|---|
| A website with one backend | Session cookie | Simple, revocable at once, the cookie is hidden from JavaScript |
| Many services, or a mobile app | Short JWT access token plus rotating refresh token | The API checks without calling the Auth Service |
| You want no password storage | Sign in with Google (or another provider), then a session | Strong sign-in handled by a specialist |
| You must end access within seconds | Sessions, or JWTs with a denylist | Plain JWTs cannot be cancelled |
| A very high request rate | JWT for the check, sessions for the first sign-in | Avoids a lookup per request |

Start simple: sessions cover most websites. Do not choose JWTs just because they sound modern.

## ⚠️ Critical Mistakes

- **Storing passwords with a fast hash or in plain text.** Use bcrypt, scrypt or Argon2 with a salt.
- **Putting secrets in a JWT.** The payload is readable by anyone who holds the token.
- **Letting the token pick its own algorithm.** Some old libraries accepted `"alg":"none"` (no signature at all). Always name the allowed algorithm when you verify.
- **Not checking `exp`, `iss` and `aud`.** A token made for another service or an old token would be accepted.
- **A long-lived JWT with no way to cancel it.** A 30-day access token cannot be ended. Keep access tokens short.
- **Keeping tokens in `localStorage`.** An injected script can read them. Prefer an HttpOnly cookie.
- **Skipping the `state` check in OAuth.** This opens the callback to CSRF.
- **Using the email as the identity from Google.** Use the `sub`.
- **No rate limit on sign-in and no limit on password reset.** Both are attack doors.
- **Telling the user which of email or password was wrong.** It leaks which accounts exist.

## Interview Q&As

**Q: What is the difference between authentication and authorization?**

A: Authentication proves who you are (a password, a code, a token). Authorization decides what you may do once we know who you are (roles and permissions). You do authentication first and authorization on every request after it.

**Q: Session or JWT: how do you choose?**

A: A session keeps data on the server and gives the browser a random id. It costs one lookup per request, but you can end it at once. A JWT carries signed claims, so any server checks it with no lookup, but it lives until it expires. For one website and one backend I choose sessions. For many services or mobile apps I choose a 15-minute JWT with a rotating refresh token, accepting that a stolen access token works for up to 15 minutes.

**Q: How do you log a user out everywhere if you use JWTs?**

A: Delete their refresh tokens so no new access tokens can be made, and keep a small denylist of cancelled token ids (or a "tokens issued before this time are invalid" timestamp per user) that the API checks. The access tokens already out there stop working at their expiry, at most 15 minutes later. Without the denylist, that 15 minutes is the delay.

**Q: Why is a password hashed with bcrypt and not SHA-256?**

A: SHA-256 is built to be fast, so an attacker with a stolen table can try billions of guesses a second. bcrypt is slow on purpose (cost 12 is about 0.25 s per guess) and includes a salt, so the same password gives different hashes and ready-made tables are useless.

**Q: What do `state` and PKCE protect against in OAuth?**

A: `state` is a random value the app checks on the callback, so a forged callback link, which would log the victim into the attacker's account, is refused (that is CSRF). PKCE protects the one-time code: even if someone steals it from the redirect, they cannot swap it for tokens without the secret `code_verifier` that never left the app.

**Q: A refresh token is used twice. What does that mean and what do you do?**

A: Two parties hold a copy of the token, so one of them is probably a thief. Delete every refresh token in that family and make the user sign in again. This is why refresh tokens are rotated: reuse becomes visible.

## Related topics

- [Role-Based Access Control](/?topic=rbac&read): what a signed-in user may do.
- [Rate Limiter](/?topic=rate-limiter&read): the counters behind the sign-in limit.
- [API Gateway](/?topic=api-gateway&read): often checks the session or token once, in front of every service.
- [Distributed Cache](/?topic=distributed-cache&read): the Redis that holds sessions, and how to keep it available.
- [Payment Idempotency](/?topic=payment-idempotency&read): another place where a copied or repeated request must be safe.

## Sources

- IETF RFC 7519: [JSON Web Token (JWT)](https://www.rfc-editor.org/rfc/rfc7519)
- IETF RFC 7636: [Proof Key for Code Exchange (PKCE)](https://www.rfc-editor.org/rfc/rfc7636)
- IETF RFC 6749: [The OAuth 2.0 Authorization Framework](https://www.rfc-editor.org/rfc/rfc6749)
- OpenID Foundation: [OpenID Connect Core 1.0](https://openid.net/specs/openid-connect-core-1_0.html)
- OWASP: [Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and [Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- Google Identity: [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)

## Why This Matters

Every product with accounts needs this, and "how do you keep users signed in?" is a common interview follow-up. A strong answer names the trade-off: sessions are easy to cancel but need a lookup, JWTs need no lookup but cannot be cancelled before they expire. Then it shows the fixes (short access tokens, rotating refresh tokens, a denylist) and the basics that are often missed: slow salted password hashes, a rate limit on sign-in, HttpOnly cookies and a checked `state` in OAuth.
