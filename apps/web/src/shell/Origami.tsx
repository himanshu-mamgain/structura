import { useEffect, useRef, useState } from 'react'

// A square of paper that folds itself into a crane. Each facet of the crane starts as one of
// the eight triangles of a square (cut by its diagonals and middle lines) and moves, corner by
// corner, to its place in the crane. A facet that turns over shows the paper's cream back, and
// a facet seen edge-on (its area shrinking) gets darker, so plain 2D triangles read as folds.
// No 3D library: one SVG, eight polygons, one requestAnimationFrame loop.

type P = [number, number]
type Facet = { from: [P, P, P]; to: [P, P, P]; light: number; order: number; wing?: 'near' | 'far' }

const C: P = [50, 50]
export const facets: Facet[] = [
  // drawn back to front
  { from: [C, [50, 14], [14, 14]], to: [[56, 55], [42, 57], [30, 14]], light: 0.86, order: 5, wing: 'far' }, // turns over: its cream back shows,
  { from: [C, [14, 14], [14, 50]], to: [[42, 66], [18, 28], [34, 62]], light: 0.95, order: 1 },
  { from: [C, [14, 50], [14, 86]], to: [[21, 32], [18, 28], [10, 34]], light: 0.82, order: 2 },
  { from: [C, [14, 86], [50, 86]], to: [[50, 54], [34, 62], [50, 72]], light: 0.92, order: 3 },
  { from: [C, [50, 86], [86, 86]], to: [[50, 54], [50, 72], [66, 62]], light: 0.72, order: 4 },
  { from: [C, [86, 86], [86, 50]], to: [[57, 65], [66, 62], [86, 28]], light: 0.86, order: 0 },
  { from: [C, [86, 50], [86, 14]], to: [[52, 57], [62, 60], [72, 12]], light: 0.8, order: 6, wing: 'near' },
  { from: [C, [86, 14], [50, 14]], to: [[52, 57], [72, 12], [40, 59]], light: 1, order: 7, wing: 'near' },
]

const area = ([a, b, c]: P[]) => ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
const clamp = (t: number) => Math.min(1, Math.max(0, t))

// Coloured on one side, cream on the other, like real origami paper.
const FRONT = [85, 124, 114]
const BACK = [246, 238, 220]
const rgb = (base: number[], k: number) => `rgb(${base.map((v) => Math.round(v * k)).join(',')})`

const FOLD_MS = 900 // one facet's fold
const STAGGER = 130 // between facets
const FOLDED = STAGGER * 7 + FOLD_MS // all eight done

/** fold: 0 = flat square, 1 = crane. flap: wing lift in -1…1. */
export function shapes(fold: (f: Facet) => number, flap: number) {
  return facets.map((f) => {
    const t = ease(fold(f))
    const pts = f.from.map((p, i) => {
      const q = f.to[i]!
      let x = p[0] + (q[0] - p[0]) * t
      let y = p[1] + (q[1] - p[1]) * t
      // Wing tips rise and fall once the crane is folded.
      if (f.wing && q[1] < 20) {
        y += flap * (f.wing === 'near' ? 9 : 6) * t
        x -= flap * 2 * t
      }
      // Mid-fold the paper lifts a little toward the viewer, like a real crease.
      y -= Math.sin(Math.PI * t) * 3
      return [x, y] as P
    })
    const now = area(pts)
    // How big this facet would be if it slid flat from square to crane: smaller than that
    // means it is tilted away, so it is shaded darker.
    const flat = Math.abs(area(f.from)) + (Math.abs(area(f.to)) - Math.abs(area(f.from))) * t
    const front = (now >= 0) === (area(f.from) >= 0)
    const turn = 0.62 + 0.38 * Math.min(1, Math.abs(now) / (flat * 0.7))
    const k = Math.min(1.08, f.light * turn)
    return { points: pts.map((p) => p.map((v) => v.toFixed(2)).join(',')).join(' '), fill: rgb(front ? FRONT : BACK, front ? k + 0.1 : k), xs: pts.map((p) => p[0]) }
  })
}

function reduced() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

/**
 * mode "loop": folds, flaps twice, unfolds, again (for loading).
 * mode "once": folds once, then flaps gently (for finishing something).
 */
export function OrigamiCrane({ mode = 'loop', size = 96, label }: { mode?: 'loop' | 'once'; size?: number; label?: string }) {
  const [, tick] = useState(0)
  const start = useRef(0)
  const still = useRef(reduced())

  useEffect(() => {
    if (still.current) return
    let id = 0
    start.current = performance.now()
    const frame = () => {
      tick((n) => n + 1)
      id = requestAnimationFrame(frame)
    }
    id = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(id)
  }, [])

  let fold: (f: Facet) => number = () => 1
  let flap = 0
  if (!still.current) {
    const ms = performance.now() - (start.current || performance.now())
    const lead = 350 // the flat square first
    if (mode === 'once') {
      const t = ms - lead
      fold = (f) => clamp((t - f.order * STAGGER) / FOLD_MS)
      flap = t > FOLDED ? Math.sin(((t - FOLDED) / 1600) * Math.PI * 2) * 0.6 : 0
    } else {
      const HOLD = 1800
      const cycle = lead + FOLDED + HOLD + FOLDED
      const t = (ms % cycle) - lead
      if (t < FOLDED) fold = (f) => clamp((t - f.order * STAGGER) / FOLD_MS)
      else if (t < FOLDED + HOLD) {
        fold = () => 1
        flap = Math.sin(((t - FOLDED) / HOLD) * Math.PI * 4)
      } else {
        // unfold in the reverse order
        const u = t - FOLDED - HOLD
        fold = (f) => 1 - clamp((u - (7 - f.order) * STAGGER) / FOLD_MS)
      }
    }
  }

  const parts = shapes(fold, flap)
  const xs = parts.flatMap((p) => p.xs)
  const width = Math.max(...xs) - Math.min(...xs)
  return (
    <svg
      className="origami"
      width={size}
      height={size}
      viewBox="0 0 100 100"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <ellipse cx="50" cy="92" rx={(width / 2) * 0.8} ry="3" className="origami-shadow" />
      {parts.map((p, i) => (
        <polygon key={i} points={p.points} fill={p.fill} className="origami-facet" />
      ))}
    </svg>
  )
}
