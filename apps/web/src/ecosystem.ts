/**
 * Himanshu's learning apps, linked to each other. Each keeps its own data on the
 * device; they connect through links only (no shared accounts, no API calls).
 * Same list and link formats as DSA Atlas's packages/shared/src/ecosystem.ts
 * (see its docs/ecosystem.md). Keep the links stable: the other app builds them.
 */

export type EcoAppId = 'structura' | 'dsa-atlas' | 'schemata' | 'testover'

/**
 * The family's name. The apps will move to subdomains of studia.dev (structura.studia.dev,
 * schemata.studia.dev, atlas.studia.dev), which lets one Studia account sign in to all of
 * them: the session cookie is set on .studia.dev. Until the domain is live, the URLs below
 * are on GitHub Pages, one sub-folder per app (see CLAUDE.md, "Deploying").
 */
export const ECOSYSTEM_NAME = 'Studia'
export const ECOSYSTEM_DOMAIN = 'studia.dev'

export interface EcoApp {
  id: EcoAppId
  name: string
  url: string
  tagline: string
  /** Accent for the app's tile in the switcher. */
  color: string
}

export const ECOSYSTEM: EcoApp[] = [
  { id: 'structura', name: 'Structura', url: 'https://himanshu-mamgain.github.io/structura', tagline: 'System design you can see working', color: '#a78bfa' },
  { id: 'dsa-atlas', name: 'DSA Atlas', url: 'https://himanshu-mamgain.github.io/dsa-atlas', tagline: 'DSA notes: brute force → optimal, complexity, revision', color: '#34d399' },
  { id: 'schemata', name: 'Schemata', url: 'https://himanshu-mamgain.github.io/schemata', tagline: 'Databases: real SQL in your browser, interview questions, a roadmap', color: '#38bdf8' },
  { id: 'testover', name: 'testover', url: 'https://himanshu-mamgain.github.io/testover', tagline: 'Daily DevOps tests from real interview questions', color: '#fb923c' },
]

const urlOf = (id: EcoAppId) => ECOSYSTEM.find((a) => a.id === id)!.url

export const ecoLinks = {
  /** DSA Atlas problems the learner linked to this Structura topic. */
  dsaProblemsForTopic: (topicId: string) => `${urlOf('dsa-atlas')}/?page=problems&structura=${encodeURIComponent(topicId)}`,
}
