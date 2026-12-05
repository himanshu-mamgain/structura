import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Who are you?',
      text: 'Authentication means proving who you are. HTTP forgets you after every request, so the app cannot rely on memory. You prove yourself once, and the browser then sends a small credential with every request.',
      focus: ['Browser / Mobile App', 'Auth Service'],
      remember: 'Authentication is "who are you?". Authorization is "what may you do?".',
    },
    {
      title: 'Keep passwords safe',
      text: 'Never store a password. Store a slow, salted hash. bcrypt with cost 12 takes about 0.25 seconds per guess. A thief with a stolen table must pay that for every guess.',
      focus: ['Auth Service', 'User Database'],
      example: '$2b$12$<22-char salt><31-char hash>\n= 60 characters\ncost 12 = 2^12 = 4,096 rounds',
    },
    {
      title: 'Stop guessing',
      text: 'The rate limiter counts sign-in tries for each email and each IP address. After 5 in a minute it answers 429. Without it, a bot could try thousands of passwords.',
      focus: ['Login Rate Limiter'],
      example: '10,000 guesses ÷ 5 a minute\n= 2,000 minutes (about 33 hours)',
    },
    {
      title: 'Way 1: a session',
      text: 'The server makes a random 128-bit id and keeps the real data in Redis. The browser gets only the id, in an HttpOnly cookie. On every request the API looks the id up.',
      focus: ['Auth Service', 'Session Store (Redis)', 'Resource API'],
      example: 'sess:a56c…c6e5 → {"user":"u_8841"}\nTTL 604,800 s (7 days)',
      remember: 'Delete the key and the session is dead at once.',
    },
    {
      title: 'Way 2: a JWT',
      text: 'A JWT is a token with three parts: header, payload and signature. The payload is readable by anyone. The signature is a hash made with a secret key, so nobody can change the payload. The API checks the signature with no lookup.',
      focus: ['Auth Service', 'Signing Key', 'Resource API'],
      example: 'header.payload.signature\n"sub":"u_8841", "exp": iat + 900\n= 240 characters',
      remember: 'Anyone can read a JWT. Never put secrets in it.',
    },
    {
      title: 'The catch with a JWT',
      text: 'You cannot cancel a JWT. If a thief copies it, it works until it expires. So keep access tokens short, about 15 minutes, and use a refresh token to get new ones.',
      focus: ['Signing Key', 'Refresh Token Store'],
      example: 'logout at 4 min\n900 s − 240 s = 660 s\nthe thief keeps 11 more minutes',
    },
    {
      title: 'Rotate refresh tokens',
      text: 'A refresh token lasts 30 days and can be used once. Each use gives a new access token and a new refresh token. If an old one comes back, someone copied it, so the server cancels the whole family.',
      focus: ['Auth Service', 'Refresh Token Store'],
      remember: 'Rotation turns theft into something you can see.',
    },
    {
      title: 'Way 3: Sign in with Google',
      text: 'With OAuth, the learner signs in at Google, and our app never sees the password. Google sends back a one-time code. Our server swaps the code for an ID token, checks its signature, and then starts its own session.',
      focus: ['Identity Provider (Google)', 'Auth Service', 'Session Store (Redis)'],
      example: 'code_challenge = base64url(SHA-256(code_verifier))\ncheck: state, signature, iss, aud, exp',
    },
    {
      title: 'Which one to use',
      text: 'For one website and one backend, a session is simple and can be ended at once. For many services or mobile apps, use a short JWT and a rotating refresh token. Add Google when you do not want to store passwords at all.',
      focus: ['Resource API', 'Session Store (Redis)'],
      remember: 'Sessions give control. JWTs give speed.',
    },
  ],
  quiz: [
    {
      question: 'A user logs out. A thief then replays the old credential. Which design refuses it at once?',
      options: ['A 15-minute JWT with no denylist', 'A session in Redis whose key was deleted', 'An ID token from Google', 'A cookie with the Secure flag'],
      answer: 1,
      why: 'Deleting the Redis key means the lookup finds nothing. A JWT is just signed text, so it keeps working until it expires.',
    },
    {
      question: 'Why is a password hashed with bcrypt and not plain SHA-256?',
      options: ['bcrypt hashes are shorter', 'bcrypt is slow on purpose and uses a salt', 'SHA-256 cannot be stored', 'bcrypt can be reversed'],
      answer: 1,
      why: 'A fast hash lets a thief try billions of guesses a second. bcrypt costs about 0.25 s a guess, and its salt makes each hash different.',
    },
    {
      question: 'A refresh token that was already used comes back. What should the server do?',
      options: ['Accept it again', 'Delete the whole token family and ask for a new sign-in', 'Make the access token last longer', 'Ignore it'],
      answer: 1,
      why: 'Two parties hold a copy, so one is probably a thief. Cancelling the family forces a fresh sign-in.',
    },
  ],
}

export default lesson
