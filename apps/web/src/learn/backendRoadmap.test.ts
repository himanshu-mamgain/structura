// npm run test:backend
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BACKEND_ROADMAP, BACKEND_TOTAL, backendItemId } from './backendRoadmap'
import { STATIC_TOPICS } from '../topics'

const ids = new Set(STATIC_TOPICS.map((t) => t.id))
// Schemata's lessons are one page per roadmap stage: /topics/<stage>.
const STAGES = ['basics', 'aggregation', 'joins', 'subqueries', 'windows', 'modelling', 'views-functions', 'app-to-database', 'indexing', 'transactions', 'scaling', 'nosql', 'internals']

test('150 items in 10 sections of 15, with unique ids', () => {
  assert.equal(BACKEND_ROADMAP.length, 10)
  for (const s of BACKEND_ROADMAP) assert.equal(s.items.length, 15, s.title)
  assert.equal(BACKEND_TOTAL, 150)
  const all = BACKEND_ROADMAP.flatMap((s) => s.items.map((_, i) => backendItemId(s, i)))
  assert.equal(new Set(all).size, 150)
})

test('every link points at a real topic or Schemata lesson', () => {
  for (const s of BACKEND_ROADMAP)
    for (const item of s.items) {
      for (const t of item.topics ?? []) assert.ok(ids.has(t), `${item.title}: no topic "${t}"`)
      if (item.schemata) assert.ok(STAGES.includes(item.schemata.replace('/topics/', '')), `${item.title}: no Schemata lesson ${item.schemata}`)
      if (item.coverage === 'missing') assert.ok(!item.topics?.length && !item.schemata, `${item.title} is "missing" but has links`)
      else assert.ok(item.topics?.length || item.schemata, `${item.title} is "${item.coverage}" but has no link`)
    }
})
