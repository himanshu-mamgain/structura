// What every function answers with. The apps call these functions from another site (GitHub Pages),
// so each answer says which sites may read it (CORS), and the browser's preflight gets a quick yes.

const ALLOWED = [/^https:\/\/himanshu-mamgain\.github\.io$/, /^https:\/\/([a-z0-9-]+\.)?studia\.dev$/, /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/]

export function cors(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') ?? ''
  return {
    ...(ALLOWED.some((r) => r.test(origin)) && { 'Access-Control-Allow-Origin': origin }),
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  }
}

export const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

/** The answer to a CORS preflight (OPTIONS), or null for any other request. */
export const preflight = (req: Request) => (req.method === 'OPTIONS' ? new Response(null, { status: 204, headers: cors(req) }) : null)

/**
 * The timers (pg_cron, see the migration) call the send functions with the shared secret
 * CRON_SECRET. Anyone else gets 401, so nobody can make them run.
 */
export const fromTimer = (req: Request) => {
  const secret = Deno.env.get('CRON_SECRET')
  return !!secret && req.headers.get('x-cron-secret') === secret
}
