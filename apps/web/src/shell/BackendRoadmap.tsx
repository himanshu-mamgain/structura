import { useState } from 'react'
import { ArrowLeft, CheckCircle2, ChevronDown, Circle, Database, ExternalLink, ListChecks } from 'lucide-react'
import { ECOSYSTEM } from '../ecosystem'
import { BACKEND_ROADMAP, BACKEND_TOTAL, backendItemId, type BackendItem, type Coverage } from '../learn/backendRoadmap'
import { toggleRoadmapStep, useProgress } from '../learn/progress'
import { TOPICS, type TopicMeta } from '../topics/catalog'
import { CopyLink } from './Share'
import { topicIcon } from './topicIcons'

// The Backend System Design checklist (?page=roadmap&part=backend): 150 interview items in
// 10 sections, each linked to where Structura or Schemata teaches it. Ticks are your own.

const topicById = new Map(TOPICS.map((t) => [t.id, t]))
const schemata = ECOSYSTEM.find((a) => a.id === 'schemata')
type Filter = 'all' | 'todo' | 'gaps'
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'todo', label: 'Not ticked' },
  { id: 'gaps', label: 'Not in Structura yet' },
]
const COVERAGE: Record<Coverage, string> = {
  covered: 'Taught',
  partial: 'Mentioned',
  missing: 'Not yet',
}

export function BackendRoadmapCard({ onOpen }: { onOpen: () => void }) {
  const progress = useProgress()
  const done = countDone(progress.roadmap)
  return (
    <button type="button" className="card roadmap-continue backend-card" onClick={onOpen}>
      <span className="roadmap-continue-label">
        <ListChecks size={14} aria-hidden /> Interview checklist
      </span>
      <strong>Backend System Design: 150 topics</strong>
      <span>
        {done} of {BACKEND_TOTAL} ticked · each linked to where it&apos;s taught
      </span>
    </button>
  )
}

const countDone = (ticks: Record<string, number> | undefined) =>
  BACKEND_ROADMAP.reduce((n, s) => n + s.items.filter((_, i) => ticks?.[backendItemId(s, i)]).length, 0)

export function BackendRoadmap({ onBack, onOpen }: { onBack: () => void; onOpen: (topic: TopicMeta) => void }) {
  const progress = useProgress()
  const [filter, setFilter] = useState<Filter>('all')
  const [closed, setClosed] = useState<Record<string, boolean>>({})
  const done = countDone(progress.roadmap)
  const gaps = BACKEND_ROADMAP.reduce((n, s) => n + s.items.filter((x) => x.coverage === 'missing').length, 0)

  return (
    <div className="roadmap roadmap-module backend-roadmap">
      <button type="button" className="btn btn-ghost roadmap-back" onClick={onBack}>
        <ArrowLeft size={16} aria-hidden /> Roadmap
      </button>
      <header className="roadmap-intro">
        <p className="roadmap-module-place">
          <ListChecks size={15} aria-hidden /> Interview checklist
        </p>
        <h1>Backend System Design</h1>
        <p>
          150 topics in 10 sections, for senior backend (SDE-2 and SDE-3) system design interviews. Each links to where Structura or
          Schemata teaches it. Tick a topic when you can explain it without notes.
        </p>
        <p className="backend-credit">List of topics by Shubham (codersoni), from his Backend System Design roadmap.</p>
        <CopyLink className="btn btn-ghost page-copy" />
        <div className="roadmap-summary">
          <span className="progress-bar" aria-hidden>
            <span style={{ width: `${(done / BACKEND_TOTAL) * 100}%` }} />
          </span>
          <span>
            {done} of {BACKEND_TOTAL} ticked · {gaps} not in Structura yet
          </span>
        </div>
      </header>

      <div className="backend-filters" role="group" aria-label="Show">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" className={`backend-filter${filter === f.id ? ' is-on' : ''}`} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
            {f.label}
          </button>
        ))}
      </div>

      {BACKEND_ROADMAP.map((section) => {
        const rows = section.items
          .map((item, i) => ({ item, id: backendItemId(section, i), n: i + 1 }))
          .filter(({ item, id }) => (filter === 'todo' ? !progress.roadmap?.[id] : filter === 'gaps' ? item.coverage === 'missing' : true))
        if (!rows.length) return null
        const ticked = section.items.filter((_, i) => progress.roadmap?.[backendItemId(section, i)]).length
        const open = !closed[section.id]
        return (
          <section key={section.id} className="card backend-section">
            <button type="button" className="backend-section-head" aria-expanded={open} onClick={() => setClosed({ ...closed, [section.id]: open })}>
              <span className="backend-section-n">{section.id}</span>
              <strong>{section.title}</strong>
              <small>
                {ticked}/{section.items.length}
              </small>
              <ChevronDown size={18} className={open ? 'is-open' : ''} aria-hidden />
            </button>
            {open && (
              <ol className="backend-items">
                {rows.map(({ item, id, n }) => (
                  <Row key={id} id={id} n={n} item={item} done={Boolean(progress.roadmap?.[id])} onOpen={onOpen} />
                ))}
              </ol>
            )}
          </section>
        )
      })}
    </div>
  )
}

function Row({ id, n, item, done, onOpen }: { id: string; n: number; item: BackendItem; done: boolean; onOpen: (topic: TopicMeta) => void }) {
  const topics = (item.topics ?? []).map((t) => topicById.get(t)).filter((t): t is TopicMeta => Boolean(t))
  return (
    <li className={`backend-item${done ? ' is-done' : ''}`}>
      <button type="button" className="roadmap-check" aria-pressed={done} title={done ? 'Mark not done' : 'Mark done'} onClick={() => toggleRoadmapStep(id)}>
        {done ? <CheckCircle2 size={20} aria-label="Done" /> : <Circle size={20} aria-label="Not done" />}
      </button>
      <div className="backend-item-body">
        <div className="backend-item-title">
          <span className="backend-item-n">{String(n).padStart(2, '0')}</span>
          <strong>{item.title}</strong>
          <span className={`backend-coverage is-${item.coverage}`}>{COVERAGE[item.coverage]}</span>
        </div>
        {(topics.length > 0 || item.schemata) && (
          <div className="roadmap-links">
            {topics.map((t) => {
              const Icon = topicIcon(t.id)
              return (
                <button key={t.id} type="button" className="roadmap-topic" onClick={() => onOpen(t)}>
                  <Icon size={14} aria-hidden /> {t.title}
                </button>
              )
            })}
            {item.schemata && schemata && (
              <a className="roadmap-guide" href={`${schemata.url}${item.schemata}`} target="_blank" rel="noreferrer">
                <Database size={13} aria-hidden /> Schemata lesson <ExternalLink size={11} aria-hidden />
              </a>
            )}
          </div>
        )}
      </div>
    </li>
  )
}
