import { ChevronRight, ListChecks, Map as MapIcon, Route } from 'lucide-react'
import { BACKEND_ROADMAP, BACKEND_TOTAL, backendItemId } from '../learn/backendRoadmap'
import { useProgress } from '../learn/progress'
import { currentArea, nextStep, ROADMAP_STEPS, stepDone } from '../learn/roadmap'
import { areaById, AREAS } from '../topics/areas'

/** Home's and Explore's way in: how far along you are and what's next. */
export function RoadmapCard({ onRoadmap }: { onRoadmap: () => void }) {
  const progress = useProgress()
  const done = ROADMAP_STEPS.filter(({ step }) => stepDone(step, progress)).length
  // The next step in the track you're on (the area of the topic you opened last).
  const area = currentArea(progress)
  const next = nextStep(progress, area) ?? nextStep(progress)
  return (
    <button type="button" className="card roadmap-card" onClick={onRoadmap}>
      <span className="roadmap-card-icon" aria-hidden>
        <Route size={26} />
      </span>
      <span className="roadmap-card-text">
        <strong>{done ? 'Your roadmap' : 'Where to start'}</strong>
        <span>{AREAS.map((a) => a.title).join(' · ')}: a track for each</span>
        {next && (
          <span className="roadmap-card-next">
            {done ? `${done} of ${ROADMAP_STEPS.length} steps · ` : ''}next in {next.part.area ? areaById(next.part.area).title : 'the final project'}: {next.step.title}
          </span>
        )}
      </span>
      <ChevronRight size={20} aria-hidden />
    </button>
  )
}

/** Home's banner, first thing on the page: how far along the roadmap you are, what's next, and the interview checklist. */
export function RoadmapBanner({ onRoadmap, onChecklist }: { onRoadmap: () => void; onChecklist: () => void }) {
  const progress = useProgress()
  const done = ROADMAP_STEPS.filter(({ step }) => stepDone(step, progress)).length
  const next = nextStep(progress, currentArea(progress)) ?? nextStep(progress)
  const ticked = BACKEND_ROADMAP.reduce((n, s) => n + s.items.filter((_, i) => progress.roadmap?.[backendItemId(s, i)]).length, 0)
  const pct = ROADMAP_STEPS.length ? Math.round((done / ROADMAP_STEPS.length) * 100) : 0
  return (
    <section className="roadmap-banner" aria-label="Roadmap">
      <button type="button" className="roadmap-banner-main" onClick={onRoadmap}>
        <span className="roadmap-banner-icon" aria-hidden>
          <MapIcon size={24} />
        </span>
        <span className="roadmap-banner-text">
          <span className="roadmap-banner-label">{done ? 'Your roadmap' : 'Start here: the roadmap'}</span>
          <strong>{next ? `Next: ${next.step.title}` : 'You finished the roadmap'}</strong>
          <span className="roadmap-banner-meta">
            <span className="roadmap-banner-bar" aria-hidden>
              <span style={{ width: `${pct}%` }} />
            </span>
            {done} of {ROADMAP_STEPS.length} steps · {AREAS.length} tracks
          </span>
        </span>
        <ChevronRight size={20} className="roadmap-banner-go" aria-hidden />
      </button>
      <button type="button" className="roadmap-banner-side" onClick={onChecklist}>
        <ListChecks size={18} aria-hidden />
        <span>
          <strong>Backend interview checklist</strong>
          <small>
            {ticked} of {BACKEND_TOTAL} ticked
          </small>
        </span>
      </button>
    </section>
  )
}
