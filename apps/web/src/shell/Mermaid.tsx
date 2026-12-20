import { useEffect, useId, useState } from 'react'

// A ```mermaid block in a deep note or study guide, drawn in the browser. Mermaid is a big
// library, so it loads only when the first diagram is on the page.

let ready: Promise<typeof import('mermaid').default> | null = null

function mermaidLib() {
  ready ??= import('mermaid').then(({ default: m }) => {
    const dark = window.matchMedia('(prefers-color-scheme: dark)').matches || document.documentElement.dataset.theme === 'dark'
    m.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'neutral' })
    return m
  })
  return ready
}

export function Mermaid({ source }: { source: string }) {
  const id = `mmd-${useId().replace(/[^a-zA-Z0-9-]/g, '')}`
  const [svg, setSvg] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    mermaidLib()
      .then((m) => m.render(id, source))
      .then(
        // Give the drawing its real width: CSS shrinks it to fit on wide screens, and lets phones scroll it.
        (r) => live && setSvg(r.width ? r.svg.replace(/^<svg([^>]*?)\swidth="100%"/, `<svg$1 width="${Math.ceil(r.width)}"`) : r.svg),
        () => live && setFailed(true),
      )
    return () => {
      live = false
    }
  }, [id, source])
  // If it can't be drawn, the source still says what the diagram shows.
  if (failed)
    return (
      <figure className="note-code">
        <pre data-lang="mermaid">
          <code>{source}</code>
        </pre>
      </figure>
    )
  return svg ? (
    <figure className="note-mermaid" role="img" dangerouslySetInnerHTML={{ __html: svg }} />
  ) : (
    <figure className="note-mermaid is-loading" aria-busy="true" />
  )
}
