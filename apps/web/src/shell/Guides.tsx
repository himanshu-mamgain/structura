import { type CSSProperties, useEffect, useState } from 'react'
import { ArrowLeft, BookMarked, ChevronRight } from 'lucide-react'
import { GUIDES, guideMeta, type GuideMeta, loadGuide } from '../guides'
import { anchor, linkBlocks } from '../learn/links'
import { plainText } from '../learn/markdown'
import type { Block } from '../learn/notesFormat'
import { areaById } from '../topics/areas'
import { TOPICS, type TopicMeta } from '../topics/catalog'
import { Blocks } from './Notes'
import { CopyLink, ShareWhatsApp } from './Share'

// Study guides (src/guides): a list at ?page=guides, and each guide at ?guide=<id>, laid out
// like Read mode: chapters (##) numbered in the contents, subchapters (###) inside them.

const words = (text: string) => text.split(/\s+/).filter(Boolean).length
const SIZES = [16, 17, 18, 20, 22]
const SIZE_KEY = 'structura:reader-size'

function chapters(blocks: Block[], from: string) {
  const intro: Block[] = []
  const list: { heading: string; blocks: Block[] }[] = []
  for (const block of blocks) {
    if (block.t === 'h1') list.push({ heading: block.r.map(([t]) => t).join(''), blocks: [] })
    else if (list.length) list.at(-1)!.blocks.push(block)
    else if (block.t !== 'hr') intro.push(block)
  }
  for (const c of list) if (c.blocks.at(-1)?.t === 'hr') c.blocks.pop()
  return { intro: linkBlocks(intro, from), chapters: list.map((c) => ({ ...c, blocks: linkBlocks(c.blocks, from, c.heading) })) }
}

export function GuideCard({ guide, onGuide }: { guide: GuideMeta; onGuide: (id: string) => void }) {
  return (
    <button type="button" className="guide-card" onClick={() => onGuide(guide.id)}>
      <span className="guide-card-icon" aria-hidden>
        <BookMarked size={20} />
      </span>
      <span className="guide-card-text">
        <span className="guide-card-kicker">Study guide · {areaById(guide.area).title}</span>
        <strong>{guide.title}</strong>
        <span>{guide.blurb}</span>
      </span>
      <ChevronRight size={18} aria-hidden />
    </button>
  )
}

export function GuideList({ onGuide }: { onGuide: (id: string) => void }) {
  return (
    <section className="guides-page">
      <header className="page-head">
        <h1>Study guides</h1>
        <p>Long, hands-on notes from real practice: every command with its real output, diagrams, what goes wrong in production, and interview questions after each chapter.</p>
        <CopyLink path="/?page=guides" />
      </header>
      {GUIDES.length ? (
        <div className="guide-list">
          {GUIDES.map((g) => (
            <GuideCard key={g.id} guide={g} onGuide={onGuide} />
          ))}
        </div>
      ) : (
        <p className="empty">The first guide is on its way.</p>
      )}
    </section>
  )
}

export function GuideView({ id, onExit, onOpen }: { id: string; onExit: () => void; onOpen: (topic: TopicMeta) => void }) {
  const meta = guideMeta(id)
  const [doc, setDoc] = useState<(ReturnType<typeof chapters> & { title?: string; words: number }) | null | undefined>()
  const [size, setSize] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(SIZE_KEY))
      return SIZES.includes(saved) ? saved : 18
    } catch {
      return 18
    }
  })
  const changeSize = (step: number) => {
    const next = SIZES[Math.min(SIZES.length - 1, Math.max(0, SIZES.indexOf(size) + step))]
    setSize(next)
    try {
      localStorage.setItem(SIZE_KEY, String(next))
    } catch {
      // Private mode: the size just isn't remembered.
    }
  }

  useEffect(() => {
    let live = true
    loadGuide(id).then(
      (md) => live && setDoc(md ? { ...chapters(md.blocks, `guide:${id}`), title: md.title, words: words(plainText(md.blocks)) } : null),
      () => live && setDoc(null),
    )
    return () => {
      live = false
    }
  }, [id])

  if (!meta || doc === null)
    return (
      <section className="guides-page">
        <p className="empty">This guide isn't here. It may have moved.</p>
        <button type="button" className="btn" onClick={onExit}>
          <ArrowLeft size={16} /> All study guides
        </button>
      </section>
    )

  const related = meta.topics.map((t) => TOPICS.find((x) => x.id === t)).filter((t): t is TopicMeta => Boolean(t))
  const jump = (heading: string) => document.getElementById(anchor(heading))?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  return (
    <article className="reader study-guide" style={{ '--reader-size': `${size}px` } as CSSProperties}>
      <div className="reader-bar">
        <button type="button" className="btn btn-ghost" onClick={onExit} aria-label="All study guides">
          <ArrowLeft size={16} /> <span>Guides</span>
        </button>
        <div className="reader-size" role="group" aria-label="Text size">
          <button type="button" onClick={() => changeSize(-1)} disabled={size === SIZES[0]} aria-label="Smaller text">
            A−
          </button>
          <button type="button" onClick={() => changeSize(1)} disabled={size === SIZES[SIZES.length - 1]} aria-label="Larger text">
            A+
          </button>
        </div>
        <ShareWhatsApp text={`${meta.title}, a study guide on Structura: ${meta.blurb}`} path={`/?guide=${id}`} label="WhatsApp" />
        <CopyLink path={`/?guide=${id}`} />
      </div>

      <header className="reader-head">
        <p className="reader-kicker">
          <BookMarked size={16} aria-hidden /> Study guide · {areaById(meta.area).title}
          {doc && <> · {Math.max(1, Math.round(doc.words / 200))} min read</>} · updated {meta.updated}
        </p>
        <h1>{doc?.title ?? meta.title}</h1>
        <p className="reader-dek">{meta.blurb}</p>
        {related.length > 0 && (
          <p className="guide-related">
            Interactive topics:{' '}
            {related.map((t, i) => (
              <span key={t.id}>
                {i > 0 && ' · '}
                <button type="button" className="link-btn" onClick={() => onOpen(t)}>
                  {t.title}
                </button>
              </span>
            ))}
          </p>
        )}
        {doc && (
          <div className="note-body reader-intro">
            <Blocks blocks={doc.intro} />
          </div>
        )}
      </header>

      {doc ? (
        <>
          <nav className="reader-toc" aria-label="Chapters">
            <h2>Chapters</h2>
            <ol>
              {doc.chapters.map((c) => (
                <li key={c.heading}>
                  <button type="button" onClick={() => jump(c.heading)}>
                    {c.heading}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          {doc.chapters.map((c, i) => (
            <section key={c.heading} id={anchor(c.heading)} className="reader-section">
              <h2>
                <span>{String(i + 1).padStart(2, '0')}</span>
                {c.heading}
              </h2>
              <div className="note-body">
                <Blocks blocks={c.blocks} />
              </div>
            </section>
          ))}
        </>
      ) : (
        <p className="reader-note">Loading the guide…</p>
      )}
    </article>
  )
}
