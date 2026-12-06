import webpush from 'npm:web-push@3.6.7'

/**
 * The VAPID keys (the key pair that signs every push), from the project's Edge Function secrets
 * VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT. One pair for every app: they all live on
 * one address now. Without them, push is simply off.
 */
export function vapid(): { publicKey: string; privateKey: string } | null {
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY')
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY')
  if (!publicKey || !privateKey) return null
  webpush.setVapidDetails(subject(Deno.env.get('VAPID_SUBJECT')), publicKey, privateKey)
  return { publicKey, privateKey }
}

/** Push services want a mailto: or https: address; a bare email gets mailto: in front. */
function subject(raw: string | undefined): string {
  const value = raw?.trim() || 'noreply@himanshu-mamgain.github.io'
  return /^(mailto:|https:)/.test(value) ? value : `mailto:${value}`
}

export const sendNotification = webpush.sendNotification.bind(webpush)
