import type { Trace } from '@structura/shared'
import { base64url, defaultTrace, json, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written for Structura from general knowledge, not adapted from a source.
// The simulator builds the real things a login makes: a SHA-256 and HMAC (written below so
// run() stays synchronous), the three parts of a signed JWT, and the PKCE challenge, so the
// strings on screen are the ones the formulas produce (checked against Node's crypto).

const BROWSER = 'Browser / Mobile App'
const LIMITER = 'Login Rate Limiter'
const AUTH = 'Auth Service'
const USERS = 'User Database'
const SESS = 'Session Store (Redis)'
const REFRESH = 'Refresh Token Store'
const KEY = 'Signing Key'
const API = 'Resource API'
const IDP = 'Identity Provider (Google)'

const NOW = Math.floor(Date.parse('2026-03-14T09:26:53Z') / 1000) // fixed so the example is stable
const ACCESS_TTL = 900 // 15 minutes
const SESSION_TTL = 7 * 86400 // 604,800 seconds
const REFRESH_TTL = 30 * 86400 // 2,592,000 seconds
const SECRET = 'demo-secret-do-not-use'

// ---- SHA-256 and HMAC, small and synchronous (the browser's own crypto is async) ----

const K = new Uint32Array(64)
for (let i = 0, n = 2; i < 64; n++) {
  let prime = true
  for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false
  if (prime) K[i++] = Math.floor((Math.cbrt(n) % 1) * 2 ** 32)
}

function sha256(bytes: Uint8Array): Uint8Array {
  const H = new Uint32Array(8)
  for (let i = 0, n = 2, found = 0; found < 8; n++) {
    let prime = true
    for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false
    if (prime) {
      H[i++] = Math.floor((Math.sqrt(n) % 1) * 2 ** 32)
      found++
    }
  }
  const len = bytes.length
  const padded = new Uint8Array((((len + 9 + 63) >> 6) << 6))
  padded.set(bytes)
  padded[len] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, Math.floor((len * 8) / 2 ** 32))
  view.setUint32(padded.length - 4, (len * 8) >>> 0)
  const w = new Uint32Array(64)
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = H
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    ;[a, b, c, d, e, f, g, h].forEach((v, i) => (H[i] = (H[i] + v) >>> 0))
  }
  const out = new Uint8Array(32)
  const ov = new DataView(out.buffer)
  H.forEach((v, i) => ov.setUint32(i * 4, v))
  return out
}

const utf8 = (s: string) => new TextEncoder().encode(s)
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

function hmacSha256(key: string, message: string): Uint8Array {
  let k: Uint8Array = utf8(key)
  if (k.length > 64) k = sha256(k)
  const inner = new Uint8Array(64).fill(0x36)
  const outer = new Uint8Array(64).fill(0x5c)
  k.forEach((x, i) => {
    inner[i] ^= x
    outer[i] ^= x
  })
  const m = utf8(message)
  const a = new Uint8Array(64 + m.length)
  a.set(inner)
  a.set(m, 64)
  const b = new Uint8Array(96)
  b.set(outer)
  b.set(sha256(a), 64)
  return sha256(b)
}

/** A signed HS256 JWT with the claims our Auth Service puts in it. */
function makeJwt(sub: string, issuedAt: number) {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const claims = { iss: 'https://auth.shop.example', aud: 'shop-api', sub, role: 'customer', iat: issuedAt, exp: issuedAt + ACCESS_TTL }
  const payload = base64url(JSON.stringify(claims))
  const signature = b64u(hmacSha256(SECRET, `${header}.${payload}`))
  return { header, payload, signature, claims, token: `${header}.${payload}.${signature}` }
}

/** The same input always gives the same "random" value, so the example is stable. */
const fakeRandomHex = (seed: string, bytes: number) => hex(sha256(utf8(seed))).slice(0, bytes * 2)
const clock = (t: number) => new Date(t * 1000).toISOString().slice(11, 19)

const METHODS = ['Session cookie (server-side)', 'JWT access + refresh token', 'Sign in with Google (OAuth)']
const LOGINS = ['Correct password', 'Wrong password', '6th wrong try in a minute']
const LATER = ['A normal request, right away', 'A request 16 minutes later', 'User logs out, a thief replays the credential']

const EMAIL = 'asha@example.com'
const USER_ID = 'u_8841'

const simulator: Simulator = {
  fields: [
    { id: 'method', label: 'How the app remembers you', options: METHODS },
    { id: 'login', label: 'What happens at sign-in', options: LOGINS },
    { id: 'later', label: 'What happens next', options: LATER },
  ],
  defaults: { method: METHODS[1], login: LOGINS[0], later: LATER[1] },
  run({ method, login, later }) {
    const m = METHODS.includes(method) ? method : METHODS[1]
    const useSession = m === METHODS[0]
    const useJwt = m === METHODS[1]
    const useGoogle = m === METHODS[2]
    const wrong = login === LOGINS[1]
    const locked = login === LOGINS[2]
    const input = `${m}, ${login.toLowerCase()}, ${later.toLowerCase()}`
    const steps: Trace['steps'] = []

    // ---- Sign-in ----
    if (useGoogle) {
      const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk' // the example from RFC 7636
      const challenge = b64u(sha256(utf8(verifier)))
      const state = fakeRandomHex('state-' + EMAIL, 16)
      steps.push({
        text: 'The learner taps "Sign in with Google". Our Auth Service makes a random state value and a secret code verifier, keeps both, and sends the browser to Google with only the hash of the verifier (the challenge). The password will never come near our servers.',
        nodes: [BROWSER, AUTH, IDP],
        data: `GET https://accounts.google.com/o/oauth2/v2/auth\n  ?response_type=code\n  &client_id=shop-web\n  &redirect_uri=https://shop.example/callback\n  &scope=openid email\n  &state=${state}\n  &code_challenge=${challenge}\n  &code_challenge_method=S256\n\ncode_challenge = base64url(SHA-256(code_verifier))`,
      })
      if (wrong || locked) {
        steps.push({
          text: locked
            ? 'Google counts the failed tries and now asks for a CAPTCHA and then locks the sign-in for a while. This protection belongs to Google, so we did not have to build it. No code is sent back to our app.'
            : 'Google checks the password and says no. The learner stays on Google\'s page. No code is sent back, so our app never learns anything and never stored a password.',
          nodes: [BROWSER, IDP],
          data: locked ? 'Google: too many attempts → challenge, then temporary lock\nredirect to our /callback: never happens' : 'Google: wrong password → try again\nredirect to our /callback: never happens',
        })
        return { input, steps }
      }
      const code = fakeRandomHex('code-' + EMAIL, 12)
      steps.push({
        text: 'The learner signs in at Google (password and, if turned on, a second step). Google sends the browser back to our callback address with a one-time code and our state value.',
        nodes: [IDP, BROWSER, AUTH],
        data: `302 https://shop.example/callback?code=${code}&state=${state}`,
      })
      steps.push({
        text: 'Our Auth Service checks that the state matches the one it kept. That proves this login started in this browser, not on a forged link. Then, server to server, it swaps the code and the verifier for tokens. Google hashes the verifier and checks it equals the challenge from step 1.',
        nodes: [AUTH, IDP],
        data: `state from callback = ${state}\nstate we kept       = ${state} ✓\n\nPOST https://oauth2.googleapis.com/token\n  grant_type=authorization_code\n  code=${code}\n  code_verifier=${verifier}\n  client_secret=••••••\n→ id_token (a JWT), access_token`,
      })
      steps.push({
        text: 'The ID token says who signed in. Our Auth Service checks its signature with Google\'s public key, and checks issuer, audience (our client id) and expiry. Then it looks up the account by (google, sub). The sub is Google\'s stable id for the person; an email can change.',
        nodes: [AUTH, USERS],
        data: `id_token claims:\n${json({ iss: 'https://accounts.google.com', aud: 'shop-web', sub: '110169484474386276334', email: EMAIL, email_verified: true, exp: NOW + 3600 })}\n\nSELECT user_id FROM identities\n WHERE provider='google' AND subject='110169484474386276334'\n→ ${USER_ID}`,
      })
      const sid = fakeRandomHex('session-' + EMAIL, 16)
      steps.push({
        text: `Now our own app takes over. It creates its own session and stores it in Redis for ${SESSION_TTL.toLocaleString()} seconds (7 days). Google was only used to prove who the learner is. The browser gets a cookie that nobody can read from JavaScript.`,
        nodes: [AUTH, SESS, BROWSER],
        data: `SET sess:${sid} {"user":"${USER_ID}"} EX ${SESSION_TTL}\n\nSet-Cookie: sid=${sid}; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_TTL}`,
      })
      sessionLater(steps, later, sid)
      return { input, steps }
    }

    // Password sign-in (session or JWT)
    steps.push({
      text: locked
        ? 'This is the 6th wrong try for this email in one minute. The rate limiter counts attempts per email and per IP address. It refuses the request before any password is checked, so a thief cannot try thousands of guesses.'
        : `The browser sends the email and password over HTTPS. The rate limiter counts tries first: ${wrong ? 'this is try 1 of 5 allowed in a minute' : 'one try so far, well under 5 a minute'}, so the request passes to the Auth Service.`,
      nodes: [BROWSER, LIMITER, ...(locked ? [] : [AUTH])],
      data: locked
        ? `INCR login:${EMAIL} → 6   (limit 5 per 60 s)\n\nHTTP 429 Too Many Requests\nRetry-After: 48`
        : `POST /login  {"email":"${EMAIL}","password":"••••••••"}\nINCR login:${EMAIL} → 1   (limit 5 per 60 s) ✓`,
    })
    if (locked) {
      steps.push({
        text: 'The app shows "Too many tries, wait a minute". The counter has a 60-second life, so a real user is only held for the rest of that minute (48 s here). A bot that needed thousands of guesses is stopped: at 5 tries a minute, 10,000 guesses would take 2,000 minutes (about 33 hours) for one account.',
        nodes: [LIMITER, BROWSER],
        data: 'HTTP 429 → the form is disabled for 48 s\n10,000 guesses ÷ 5 a minute = 2,000 minutes ≈ 33.3 hours',
      })
      return { input, steps }
    }

    steps.push({
      text: wrong
        ? 'The Auth Service loads the user and hashes the typed password with the same salt and cost. The hashes differ. It answers with the same vague message whether the email exists or not, so an attacker cannot learn which emails have accounts.'
        : 'The Auth Service loads the user row and hashes the typed password with the salt stored in the row. A password hash such as bcrypt is slow on purpose (about 0.25 s), so a stolen table is expensive to crack. The hashes match.',
      nodes: [AUTH, USERS],
      data: `SELECT id, password_hash FROM users WHERE email='${EMAIL}'\npassword_hash = $2b$12$<22-char salt><31-char hash>   (60 chars)\n         cost 12 = 2^12 = 4,096 rounds\n\n${wrong ? 'bcrypt(typed, salt) ≠ stored → HTTP 401 {"error":"Invalid email or password"}' : 'bcrypt(typed, salt) = stored ✓'}`,
    })
    if (wrong) return { input, steps }

    if (useSession) {
      const sid = fakeRandomHex('session-' + EMAIL, 16)
      steps.push({
        text: `The Auth Service makes a long random session id (128 bits, so it cannot be guessed) and saves it in Redis with the user's id and a time to live of ${SESSION_TTL.toLocaleString()} seconds (7 days). The id means nothing by itself; the data stays on the server.`,
        nodes: [AUTH, SESS],
        data: `SET sess:${sid} {"user":"${USER_ID}","role":"customer"} EX ${SESSION_TTL}\n\n128 bits = 16 bytes = 32 hex characters`,
      })
      steps.push({
        text: 'The browser receives the id in a cookie. HttpOnly hides it from JavaScript, Secure sends it only over HTTPS, and SameSite stops other sites from sending it. The browser attaches it to every request after this.',
        nodes: [AUTH, BROWSER],
        data: `HTTP 200\nSet-Cookie: sid=${sid}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL}`,
      })
      sessionLater(steps, later, sid)
      return { input, steps }
    }

    // JWT
    void useJwt
    const jwt = makeJwt(USER_ID, NOW)
    const refreshToken = fakeRandomHex('refresh-' + EMAIL, 32)
    const refreshHash = hex(sha256(utf8(refreshToken)))
    steps.push({
      text: `The Auth Service signs an access token: a JWT with three parts joined by dots. The header and payload are only base64url text, anyone can read them. The signature is an HMAC (a keyed hash) of the first two parts, so nobody can change them without the key. It lasts ${ACCESS_TTL} seconds (15 minutes). It also makes a refresh token: 256 random bits, stored only as a hash.`,
      nodes: [AUTH, KEY, REFRESH],
      data: `header    ${jwt.header}\n          = ${JSON.stringify({ alg: 'HS256', typ: 'JWT' })}\npayload   ${jwt.payload}\n          = ${JSON.stringify(jwt.claims)}\nsignature ${jwt.signature}\n          = base64url(HMAC-SHA256(secret, header + "." + payload))\n\ntoken is ${jwt.token.length} characters\nexp = iat + ${ACCESS_TTL} = ${jwt.claims.exp} (${clock(jwt.claims.exp)} UTC)\n\nrefresh token (256 bits) = ${refreshToken}\nstored: sha256 = ${refreshHash.slice(0, 24)}…, expires in ${REFRESH_TTL.toLocaleString()} s (30 days)`,
    })
    steps.push({
      text: 'The browser gets both. The access token goes in memory and in the Authorization header of each call. The refresh token goes in an HttpOnly cookie that is sent only to /refresh. This example signs with one shared secret (HS256); in production, use a private key (RS256 or ES256), so the API needs only the public key to check tokens.',
      nodes: [AUTH, BROWSER],
      data: `HTTP 200\n${json({ access_token: jwt.token.slice(0, 40) + '…', token_type: 'Bearer', expires_in: ACCESS_TTL })}\nSet-Cookie: refresh=${refreshToken.slice(0, 12)}…; HttpOnly; Secure; Path=/refresh; Max-Age=${REFRESH_TTL}`,
    })
    jwtLater(steps, later, jwt, refreshToken)
    return { input, steps }
  },
}

function sessionLater(steps: Trace['steps'], later: string, sid: string) {
  if (later === LATER[2]) {
    steps.push({
      text: 'The learner logs out. The server deletes the session from Redis. This is the big strength of sessions: the server can end one at any moment.',
      nodes: [BROWSER, API, SESS],
      data: `POST /logout  Cookie: sid=${sid}\nDEL sess:${sid} → 1 (deleted)\nSet-Cookie: sid=; Max-Age=0`,
    })
    steps.push({
      text: 'A thief who copied the cookie earlier now replays it. The Resource API looks the id up in Redis and finds nothing. The request is refused straight away, with zero seconds of extra access.',
      nodes: [BROWSER, API, SESS],
      data: `GET /api/orders  Cookie: sid=${sid}\nGET sess:${sid} → (nil)\n\nHTTP 401 Unauthorized`,
    })
    return
  }
  const wait = later === LATER[1]
  steps.push({
    text: wait
      ? 'Sixteen minutes pass. Nothing has expired: the session lives 7 days, and most apps renew it a little on each visit (a sliding expiry). The browser sends the same cookie and the Resource API asks Redis who it is.'
      : 'The browser asks for the learner\'s orders. It sends the cookie automatically. The Resource API asks Redis who the cookie belongs to. This is one fast lookup (well under 1 ms) on every request.',
    nodes: [BROWSER, API, SESS],
    data: `GET /api/orders  Cookie: sid=${sid}\nGET sess:${sid} → {"user":"${USER_ID}","role":"customer"}${wait ? `\nEXPIRE sess:${sid} ${SESSION_TTL}   (slide the expiry)` : ''}\n\nHTTP 200  [orders of ${USER_ID}]`,
  })
}

function jwtLater(steps: Trace['steps'], later: string, jwt: ReturnType<typeof makeJwt>, refreshToken: string) {
  const verify = (t: number, tag: string) =>
    `GET /api/orders  Authorization: Bearer ${jwt.token.slice(0, 24)}…\nrecompute HMAC(secret, header.payload) = ${jwt.signature.slice(0, 16)}… ${tag}\nexp ${jwt.claims.exp} ${jwt.claims.exp > t ? '>' : '≤'} now ${t} → ${jwt.claims.exp > t ? 'valid' : 'expired'}`
  if (later === LATER[0]) {
    steps.push({
      text: 'The browser asks for the orders and sends the access token. The Resource API recomputes the signature with the key and compares it. It also checks the expiry. It never calls the Auth Service or a database: this check is pure maths, so any number of API servers can do it.',
      nodes: [BROWSER, API, KEY],
      data: `${verify(NOW + 5, '= received ✓')}\n\nHTTP 200  [orders of ${jwt.claims.sub}]`,
    })
    return
  }
  if (later === LATER[1]) {
    const t = NOW + 16 * 60
    steps.push({
      text: `Sixteen minutes later the access token is ${t - jwt.claims.exp} seconds past its ${ACCESS_TTL}-second life. The Resource API checks the expiry first and refuses it. Short life is the point: a stolen token stops working soon.`,
      nodes: [BROWSER, API],
      data: `${verify(t, '')}\n\nHTTP 401 {"error":"token_expired"}`,
    })
    const next = makeJwt(jwt.claims.sub, t)
    const nextRefresh = fakeRandomHex('refresh2-' + refreshToken, 32)
    steps.push({
      text: 'The app quietly calls /refresh. The Auth Service hashes the refresh token, finds it, and checks it is unused and not expired. It then rotates: the old refresh token is marked used, and a new access token and a new refresh token are issued. If a used refresh token ever comes back, someone copied it, and the whole family is cancelled.',
      nodes: [BROWSER, AUTH, REFRESH, KEY],
      data: `POST /refresh  Cookie: refresh=${refreshToken.slice(0, 12)}…\nSELECT * FROM refresh_tokens WHERE token_hash='${hex(sha256(utf8(refreshToken))).slice(0, 16)}…'\n→ found, used_at = null, not expired ✓\nUPDATE … SET used_at = now()\n\nnew access token, exp = ${next.claims.exp} (${clock(next.claims.exp)} UTC)\nnew refresh token = ${nextRefresh.slice(0, 12)}…`,
    })
    steps.push({
      text: 'The app repeats the failed request with the new access token and it works. The learner saw nothing. The Auth Service handled 1 call in 15 minutes for this user, while the Resource API handled all the others alone.',
      nodes: [BROWSER, API],
      data: `GET /api/orders  Authorization: Bearer ${next.token.slice(0, 24)}…\nsignature ✓, exp ${next.claims.exp} > now ${t} ✓\n\nHTTP 200  [orders of ${jwt.claims.sub}]`,
    })
    return
  }
  // Logout, then a thief replays
  const loggedOut = NOW + 240 // 4 minutes after sign-in
  const left = jwt.claims.exp - loggedOut
  steps.push({
    text: 'The learner logs out 4 minutes after signing in. The server deletes the refresh token, so no new access tokens can be made. But the access token already in the thief\'s hands is just signed text. Nothing on a server says "this one is cancelled".',
    nodes: [BROWSER, AUTH, REFRESH],
    data: `POST /logout\nDELETE FROM refresh_tokens WHERE token_hash='${hex(sha256(utf8(refreshToken))).slice(0, 16)}…'\nlogged out at ${clock(loggedOut)} UTC  (${loggedOut - NOW} s after sign-in)`,
  })
  steps.push({
    text: `The thief replays the stolen access token and the Resource API accepts it. The signature is right and ${left} seconds (${left / 60} minutes) of life remain. The thief cannot refresh, so access ends at ${clock(jwt.claims.exp)} UTC. A sessions design would have refused this at once. To cut the gap you can shorten the lifetime, or keep a small list of cancelled token ids and check it, which brings back one lookup per request.`,
    nodes: [BROWSER, API, KEY],
    data: `${verify(loggedOut + 30, '= received ✓')}\n\nHTTP 200  (still valid for ${left - 30} more seconds)\nPOST /refresh with the stolen refresh token → 401 (deleted)`,
  })
}

export const authentication: StaticTopic = {
  kind: 'static',
  difficulty: 'Intermediate',
  id: 'authentication',
  title: 'Authentication: Sessions, JWT and OAuth',
  blurb: 'How an app knows who you are after you sign in: session cookies, signed tokens and "Sign in with Google"',
  guides: [
    'cookies-vs-sessions-vs-jwt-vs-paseto',
    'jwt-101-key-to-stateless-authentication',
    'oauth-20-flows',
    'session-cookie-jwt-token-sso-and-oauth-2',
    'top-4-forms-of-authentication-mechanisms',
  ],
  takeaways: [
    'Authentication answers "who are you?"; authorization answers "what may you do?". This topic is the first one.',
    'A session keeps the data on the server and gives the browser a random id, so you can end it at any moment, at the cost of one lookup per request.',
    'A JWT carries signed claims, so any server can check it with no lookup, but you cannot cancel it before it expires.',
    'Use short access tokens (about 15 minutes) with a rotating refresh token, so a stolen token stops working soon.',
    'Store passwords only as slow salted hashes (bcrypt, Argon2), and rate limit sign-in tries per account and per IP address.',
    'With "Sign in with Google" (OAuth with PKCE), the password never reaches you; verify the state, the signature, the issuer and the audience.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [{ id: 'auth', label: 'Our backend' }],
    nodes: [
      { id: 'browser', label: BROWSER, shape: 'ellipse', color: 'blue', group: null },
      { id: 'limiter', label: LIMITER, shape: 'diamond', color: 'violet', group: 'auth' },
      { id: 'auth', label: AUTH, shape: 'rectangle', color: 'violet', group: 'auth' },
      { id: 'users', label: USERS, shape: 'rectangle', color: 'green', group: 'auth' },
      { id: 'sess', label: SESS, shape: 'rectangle', color: 'red', group: 'auth' },
      { id: 'refresh', label: REFRESH, shape: 'rectangle', color: 'green', group: 'auth' },
      { id: 'key', label: KEY, shape: 'rectangle', color: 'orange', group: 'auth' },
      { id: 'api', label: API, shape: 'rectangle', color: 'violet', group: 'auth' },
      { id: 'idp', label: IDP, shape: 'cloud', color: 'blue', group: null },
    ],
    edges: [
      { from: 'browser', to: 'limiter', label: 'POST /login', dashed: false },
      { from: 'limiter', to: 'auth', label: 'under 5 a minute', dashed: false },
      { from: 'auth', to: 'users', label: 'check password hash', dashed: false },
      { from: 'auth', to: 'sess', label: 'create session', dashed: false },
      { from: 'auth', to: 'refresh', label: 'save refresh token', dashed: false },
      { from: 'auth', to: 'key', label: 'sign access token', dashed: false },
      { from: 'browser', to: 'api', label: 'cookie or Bearer token', dashed: false },
      { from: 'api', to: 'sess', label: 'look up session', dashed: false },
      { from: 'api', to: 'key', label: 'verify signature', dashed: false },
      { from: 'browser', to: 'idp', label: 'Sign in with Google', dashed: true },
      { from: 'idp', to: 'auth', label: 'code on redirect', dashed: true },
      { from: 'auth', to: 'idp', label: 'swap code for ID token', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'users',
        name: 'users',
        columns: [
          { name: 'id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'email', type: 'text', pk: false, fk: null, nullable: false, unique: true },
          { name: 'password_hash', type: 'char(60)', pk: false, fk: null, nullable: true, unique: false },
          { name: 'role', type: 'text', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'identities',
        name: 'identities',
        columns: [
          { name: 'provider', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'subject', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'user_id', type: 'text', pk: false, fk: 'users.id', nullable: false, unique: false },
        ],
        indexes: ['(user_id)'],
      },
      {
        id: 'refresh_tokens',
        name: 'refresh_tokens',
        columns: [
          { name: 'token_hash', type: 'char(64)', pk: true, fk: null, nullable: false, unique: false },
          { name: 'user_id', type: 'text', pk: false, fk: 'users.id', nullable: false, unique: false },
          { name: 'family_id', type: 'uuid', pk: false, fk: null, nullable: false, unique: false },
          { name: 'expires_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
          { name: 'used_at', type: 'timestamptz', pk: false, fk: null, nullable: true, unique: false },
        ],
        indexes: ['(family_id) — cancel a whole family at once', '(expires_at) — delete old rows'],
      },
      {
        id: 'sessions',
        name: 'sessions (kept in Redis)',
        columns: [
          { name: 'session_id', type: 'char(32)', pk: true, fk: null, nullable: false, unique: false },
          { name: 'user_id', type: 'text', pk: false, fk: 'users.id', nullable: false, unique: false },
          { name: 'ttl_seconds', type: 'int', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
    ],
    relations: [
      { from: 'identities', to: 'users', kind: 'one-to-many', label: 'signs in as' },
      { from: 'refresh_tokens', to: 'users', kind: 'one-to-many', label: 'belongs to' },
      { from: 'sessions', to: 'users', kind: 'one-to-many', label: 'belongs to' },
    ],
  },
  explanation: {
    title: 'Authentication: Sessions, JWT and OAuth',
    summary:
      'HTTP forgets you after every request, so after sign-in the app must recognise you again on the next one. A session cookie does it with a random id and a server-side lookup. A JWT does it with a signed token any server can check alone. "Sign in with Google" hands the password step to someone else. Each choice trades control for speed.',
    sections: [
      {
        heading: 'Overview',
        body: 'Authentication means proving who you are. Authorization (the RBAC topic) decides what you may do once we know. HTTP has no memory, so a sign-in only helps if the app can recognise you on every later request. There are three common ways. A session keeps your data on the server and gives the browser an id. A JWT (JSON Web Token) puts signed data in the token itself. OAuth lets another site, like Google, prove who you are. Real systems often mix them: Google proves you, then the app starts its own session.',
      },
      {
        heading: 'Requirements',
        body: '- Passwords are never stored or logged in plain text.\n- A thief cannot guess a credential or try millions of passwords.\n- A stolen credential stops working soon, and a logout really logs out.\n- Checking who a request belongs to adds little time, because it happens on every request.\n- Sign-in works on web and mobile, and across many API servers.',
      },
      {
        heading: 'Capacity estimates',
        body: '- Sign-ins: 2 million daily users, each signing in once, is 2 million ÷ 86,400 s ≈ 23 a second on average. Allow 10 times that at the morning peak: about 230 a second.\n- Password hashing: bcrypt cost 12 takes about 0.25 s on one core (measure on your own hardware). 230 a second × 0.25 s ≈ 58 cores busy at the peak. Hashing is the most costly part of authentication, and it is slow on purpose.\n- Sessions: 1 million signed-in users × about 500 bytes each = 500 MB in Redis. At 20k requests a second that is 20k lookups a second, which fits one Redis node (about 100k operations a second) with room to spare.\n- JWT refresh: 1 million active users ÷ 900 s (15 minutes) ≈ 1,111 refresh calls a second, while the API checks every other request with no lookup.\n- Token size: our example access token is 240 characters. It travels with every request, so 20k requests a second sends about 4.8 MB a second of token headers.',
      },
      {
        heading: 'Step by step',
        body: '1. The Browser / Mobile App sends the email and password to the Login Rate Limiter, which counts tries per email and per IP address.\n2. Under 5 tries a minute, the Login Rate Limiter passes the request to the Auth Service. Past that it answers 429.\n3. The Auth Service reads the user from the User Database and compares the password hash. A wrong password gets the same vague 401 whether or not the email exists.\n4. With sessions, the Auth Service saves a random id in the Session Store (Redis) and sets it as an HttpOnly cookie.\n5. With a JWT, the Auth Service uses the Signing Key to sign a 15-minute access token, and saves a hashed refresh token in the Refresh Token Store.\n6. With Google, the Browser / Mobile App goes to the Identity Provider (Google) first. Google sends back a code, and the Auth Service swaps it for an ID token, then starts a session as in step 4.\n7. On later calls the Resource API looks the cookie up in the Session Store (Redis), or checks the token\'s signature with the Signing Key.\n8. When a JWT expires, the app sends the refresh token to the Auth Service, which rotates it in the Refresh Token Store.',
      },
      {
        heading: 'Components',
        body: '- Browser / Mobile App: shows the sign-in form, keeps the cookie or tokens, and sends them with every call.\n- Login Rate Limiter: counts sign-in tries and refuses after 5 a minute, so passwords cannot be guessed in bulk.\n- Auth Service: checks passwords, creates sessions, signs tokens, rotates refresh tokens and talks to Google.\n- User Database: keeps users with salted password hashes, and the links to Google accounts.\n- Session Store (Redis): keeps each session by its random id, with a time to live, so old ones disappear by themselves.\n- Refresh Token Store: keeps only hashes of refresh tokens, with their expiry, whether they were used, and their family.\n- Signing Key: the secret (or private key) that signs tokens. The API uses it (or the public half) to verify them.\n- Resource API: the service that holds the real data. It checks the session or token on every request.\n- Identity Provider (Google): proves who the person is, so we never touch the password.',
      },
      {
        heading: 'Key decisions',
        body: '- Session or JWT: sessions can be ended at once and need a lookup. JWTs need no lookup and live until they expire. Browsers talking to one backend usually do best with sessions; many separate services and mobile apps lean on JWTs.\n- Where to keep the credential: an HttpOnly cookie cannot be read by injected JavaScript. A token in localStorage can. Prefer the cookie for web.\n- Access token life: 15 minutes is a common balance. Shorter means safer but more refresh calls.\n- Refresh rotation: every use gives a new refresh token. A reused old one means theft, so cancel the family.\n- Password hash: bcrypt, scrypt or Argon2, with a per-user salt. Never plain SHA-256 for passwords, because it is fast.\n- Build or buy: a service such as Google, Auth0 or Keycloak spares you password storage, reset flows and 2FA (two-factor authentication).',
      },
      {
        heading: 'Scaling and failure',
        body: '- Many API servers: sessions need a shared store (Redis), so no server keeps them in its own memory. JWTs need nothing shared.\n- Redis down: with sessions, nobody can be recognised. Run a replica and fail over, and decide in advance whether to fail closed (refuse) or open (never open for sign-in).\n- Key leak: rotate the signing key, publish old and new public keys (a JWKS, JSON Web Key Set) so tokens in flight still verify, then retire the old one.\n- Clock differences between servers make exp checks off by a few seconds, so allow a small leeway (about 30 s).\n- Credential stuffing (bots trying leaked passwords from other sites): rate limit, add CAPTCHA, check passwords against breach lists, and offer 2FA.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- How do you log a user out everywhere if you use JWTs?\n- Why is a password hashed with bcrypt and not SHA-256?\n- Where would you store a JWT in a browser, and what can go wrong with each place?\n- What do the state value and PKCE protect against in OAuth?\n- How would you design "sign out all devices" and "password changed, so cancel every session"?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Sign and check a JWT',
        language: 'javascript',
        source: `import jwt from 'jsonwebtoken'

const SECRET = process.env.JWT_SECRET // in production prefer a private key (RS256)

// Issue a token that lasts 15 minutes.
export const issue = (userId) =>
  jwt.sign({ sub: userId, role: 'customer' }, SECRET, {
    algorithm: 'HS256',
    expiresIn: '15m',
    issuer: 'https://auth.shop.example',
    audience: 'shop-api',
  })

// Check it. Name the algorithm: never trust the one the token claims.
export const check = (token) =>
  jwt.verify(token, SECRET, {
    algorithms: ['HS256'],
    issuer: 'https://auth.shop.example',
    audience: 'shop-api',
    clockTolerance: 30, // seconds of clock difference we accept
  })`,
        versions: [
          {
            language: 'python',
            source: `import os, time, jwt  # PyJWT

SECRET = os.environ["JWT_SECRET"]
ISS, AUD = "https://auth.shop.example", "shop-api"

# Issue a token that lasts 15 minutes.
def issue(user_id):
    now = int(time.time())
    claims = {"sub": user_id, "role": "customer", "iss": ISS, "aud": AUD,
              "iat": now, "exp": now + 900}
    return jwt.encode(claims, SECRET, algorithm="HS256")

# Check it. Name the algorithm: never trust the one the token claims.
def check(token):
    return jwt.decode(token, SECRET, algorithms=["HS256"],
                      issuer=ISS, audience=AUD, leeway=30)`,
          },
        ],
      },
      {
        title: 'Sessions in Redis with a safe cookie',
        language: 'javascript',
        source: `import { randomBytes } from 'node:crypto'
import bcrypt from 'bcrypt'

const SESSION_TTL = 7 * 24 * 3600 // 604,800 seconds

export async function login(req, res, { db, redis }) {
  const { email, password } = req.body
  const user = await db.users.findByEmail(email)
  // Compare even when the user is missing, so the time does not reveal it.
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH)
  if (!user || !ok) return res.status(401).json({ error: 'Invalid email or password' })

  const sid = randomBytes(16).toString('hex') // 128 bits, 32 hex characters
  await redis.set(\`sess:\${sid}\`, JSON.stringify({ user: user.id }), 'EX', SESSION_TTL)
  res.cookie('sid', sid, { httpOnly: true, secure: true, sameSite: 'lax', maxAge: SESSION_TTL * 1000 })
  res.json({ ok: true })
}

export async function logout(req, res, { redis }) {
  await redis.del(\`sess:\${req.cookies.sid}\`) // gone at once: the thief's copy stops working
  res.clearCookie('sid')
  res.json({ ok: true })
}`,
        versions: [
          {
            language: 'python',
            source: `import secrets, json, bcrypt
from flask import request, jsonify, make_response

SESSION_TTL = 7 * 24 * 3600  # 604,800 seconds

def login():
    body = request.get_json()
    user = db.find_user_by_email(body["email"])
    # Compare even when the user is missing, so the time does not reveal it.
    stored = user.password_hash if user else DUMMY_HASH
    ok = bcrypt.checkpw(body["password"].encode(), stored)
    if not user or not ok:
        return jsonify(error="Invalid email or password"), 401

    sid = secrets.token_hex(16)  # 128 bits, 32 hex characters
    redis.set(f"sess:{sid}", json.dumps({"user": user.id}), ex=SESSION_TTL)
    resp = make_response(jsonify(ok=True))
    resp.set_cookie("sid", sid, httponly=True, secure=True, samesite="Lax", max_age=SESSION_TTL)
    return resp`,
          },
        ],
      },
      {
        title: 'Rotate a refresh token',
        language: 'javascript',
        source: `import { createHash, randomBytes } from 'node:crypto'

const sha = (s) => createHash('sha256').update(s).digest('hex')

export async function refresh(token, db) {
  const row = await db.refreshTokens.find(sha(token)) // we store only the hash
  if (!row || row.expiresAt < new Date()) throw new Error('invalid')

  if (row.usedAt) {
    // An old token came back: someone copied it. Cancel the whole family.
    await db.refreshTokens.deleteFamily(row.familyId)
    throw new Error('reuse detected')
  }
  await db.refreshTokens.markUsed(row.hash)

  const next = randomBytes(32).toString('hex') // 256 random bits
  await db.refreshTokens.insert({ hash: sha(next), userId: row.userId, familyId: row.familyId })
  return { refreshToken: next, accessToken: issue(row.userId) }
}`,
      },
      {
        title: 'Hash a password, and the PKCE challenge',
        language: 'javascript',
        source: `import bcrypt from 'bcrypt'
import { createHash, randomBytes } from 'node:crypto'

// Cost 12 means 2^12 = 4,096 rounds: about 0.25 s here, on purpose.
const hash = await bcrypt.hash('correct horse battery', 12)
// $2b$12$<22-char salt><31-char hash>  = 60 characters, salt included

// PKCE: keep the verifier secret, send only its hash to the provider.
const verifier = randomBytes(32).toString('base64url')
const challenge = createHash('sha256').update(verifier).digest('base64url')
// For verifier dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk the challenge is
// E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM (the example in RFC 7636)`,
      },
    ],
    related: ['Role-based access control', 'Rate limiter', 'API gateway', 'Distributed cache', 'Payment idempotency'],
  },
  simulator,
}
