import { createClient } from 'npm:@supabase/supabase-js@2'

// A small key-value store on two Supabase tables (supabase/migrations/…_push.sql), with the same
// calls the Netlify Blobs store had: get, setJSON, delete, list. Only the functions use it: they
// run with the service role key, which Supabase gives every function; the tables have row-level
// security on and no policies, so nobody else can read them.

const db = () => createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

export type App = 'structura' | 'dsa-atlas' | 'studia'

/** One app's push records, keyed by a hash of each browser's endpoint. */
export function records<T>(app: App) {
  const client = db()
  return {
    async get(key: string): Promise<T | null> {
      const { data, error } = await client.from('push_records').select('record').eq('app', app).eq('key', key).maybeSingle()
      if (error) throw error
      return (data?.record as T | undefined) ?? null
    },
    async setJSON(key: string, record: T): Promise<void> {
      const { error } = await client.from('push_records').upsert({ app, key, record, updated_at: new Date().toISOString() })
      if (error) throw error
    },
    async delete(key: string): Promise<void> {
      const { error } = await client.from('push_records').delete().eq('app', app).eq('key', key)
      if (error) throw error
    },
    /** Every record, a page at a time. */
    async *all(): AsyncGenerator<{ key: string; record: T }> {
      for (let from = 0; ; from += 500) {
        const { data, error } = await client.from('push_records').select('key, record').eq('app', app).order('key').range(from, from + 499)
        if (error) throw error
        for (const row of data ?? []) yield { key: row.key as string, record: row.record as T }
        if (!data || data.length < 500) return
      }
    },
  }
}

/** Small values one app's functions remember between runs (e.g. topics already announced). */
export function meta(app: App) {
  const client = db()
  return {
    async get<V>(name: string): Promise<V | null> {
      const { data, error } = await client.from('push_meta').select('value').eq('app', app).eq('name', name).maybeSingle()
      if (error) throw error
      return (data?.value as V | undefined) ?? null
    },
    async setJSON(name: string, value: unknown): Promise<void> {
      const { error } = await client.from('push_meta').upsert({ app, name, value })
      if (error) throw error
    },
  }
}
