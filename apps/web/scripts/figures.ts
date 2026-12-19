// Hand-drawn figures for the deep notes, drawn with rough.js like the diagrams.
// Run: npx tsx scripts/figures.ts (writes public/figures/*.svg; commit them).
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import rough from 'roughjs'
import { INK } from '../src/diagram/sketch'

const OUT = join(import.meta.dirname, '..', 'public', 'figures')
const PAPER = '#fbf7ee'
const TEXT = '#3d2f24'
const MUTED = '#7a6650'
const FONT = "Inter, 'Segoe UI', system-ui, -apple-system, sans-serif"

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

class Sheet {
  private parts: string[] = []
  private gen = rough.generator()
  private seed = 7
  constructor(
    readonly w: number,
    readonly h: number,
  ) {}

  private draw(d: ReturnType<ReturnType<typeof rough.generator>['rectangle']>) {
    for (const p of this.gen.toPaths(d)) {
      this.parts.push(`<path d="${p.d}" stroke="${p.stroke}" stroke-width="${p.strokeWidth}" fill="${p.fill ?? 'none'}" stroke-linecap="round" stroke-linejoin="round"/>`)
    }
  }

  box(x: number, y: number, w: number, h: number, ink: string, { fill = false, dashed = false, tint = false } = {}) {
    const color = INK[ink] ?? ink
    // An opaque card, so hatching behind it never runs through its text.
    this.parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${PAPER}"/>`)
    if (tint) this.parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${color}" fill-opacity="0.08"/>`)
    if (fill) this.parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${color}" fill-opacity="0.07"/>`)
    this.draw(
      this.gen.rectangle(x, y, w, h, {
        stroke: color,
        strokeWidth: 2,
        roughness: 1.1,
        bowing: 1,
        seed: this.seed++,
        strokeLineDash: dashed ? [10, 8] : undefined,
        fill: fill ? color : undefined,
        fillStyle: 'hachure',
        hachureGap: 14,
        hachureAngle: -41,
        fillWeight: 0.6,
      }),
    )
  }

  arrow(x1: number, y1: number, x2: number, y2: number, ink: string) {
    const color = INK[ink] ?? ink
    this.draw(this.gen.line(x1, y1, x2, y2, { stroke: color, strokeWidth: 2.2, roughness: 0.9, seed: this.seed++ }))
    const a = Math.atan2(y2 - y1, x2 - x1)
    const head = (t: number) => [x2 - 16 * Math.cos(a + t), y2 - 16 * Math.sin(a + t)] as const
    const [lx, ly] = head(0.45)
    const [rx, ry] = head(-0.45)
    this.draw(this.gen.linearPath([[lx, ly], [x2, y2], [rx, ry]], { stroke: color, strokeWidth: 2.2, roughness: 0.6, seed: this.seed++ }))
  }

  text(x: number, y: number, s: string, { size = 20, weight = 400, color = TEXT, anchor = 'start', italic = false } = {}) {
    this.parts.push(
      `<text x="${x}" y="${y}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="${anchor}"${italic ? ' font-style="italic"' : ''}>${esc(s)}</text>`,
    )
  }

  svg(title: string) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${this.w} ${this.h}" width="${this.w}" height="${this.h}" role="img" aria-label="${esc(title)}">
<title>${esc(title)}</title>
<rect width="100%" height="100%" rx="18" fill="${PAPER}"/>
${this.parts.join('\n')}
</svg>
`
  }
}

// What lives inside what in ECS. The task definition is a recipe that sits beside the
// service, not a box inside it: the service and run-task both start tasks from it.
function ecsNesting() {
  const s = new Sheet(760, 1010)

  // The recipe, outside everything that runs.
  s.box(150, 24, 460, 150, 'green', { fill: true })
  s.text(380, 60, 'Task definition  orders-api:42', { size: 23, weight: 700, anchor: 'middle', color: INK.green })
  s.text(380, 92, 'image orders-api:9f3c2ab · 0.5 vCPU · 1 GB', { size: 18, anchor: 'middle' })
  s.text(380, 120, 'port 3000 · secrets · logs · two roles', { size: 18, anchor: 'middle' })
  s.text(380, 154, 'a recipe: nothing runs inside it', { size: 17, anchor: 'middle', color: MUTED, italic: true })

  // What runs.
  s.box(14, 200, 732, 796, 'grey')
  s.text(34, 232, 'Amazon ECS', { size: 20, weight: 700, color: MUTED })

  s.box(34, 290, 692, 690, 'blue', { dashed: true })
  s.text(54, 322, 'Cluster: shop', { size: 21, weight: 700, color: INK.blue })

  s.box(54, 338, 430, 470, 'violet', { tint: true })
  s.text(74, 372, 'Service: orders-api', { size: 21, weight: 700, color: INK.violet })
  s.text(74, 398, 'keeps 3 tasks running, behind the load balancer', { size: 15, color: MUTED })

  const tasks = [
    ['Task 1', '10.0.10.37 · zone a'],
    ['Task 2', '10.0.11.52 · zone b'],
    ['Task 3', '10.0.10.41 · zone a'],
  ]
  tasks.forEach(([name, ip], i) => {
    const y = 418 + i * 126
    s.box(74, y, 390, 112, 'orange')
    s.text(92, y + 30, name, { size: 19, weight: 700, color: INK.orange })
    s.text(446, y + 30, ip, { size: 15, color: MUTED, anchor: 'end' })
    s.box(92, y + 46, 354, 50, 'black')
    s.text(269, y + 78, 'container: api (port 3000)', { size: 17, anchor: 'middle' })
  })

  s.box(504, 338, 202, 300, 'orange', { tint: true })
  s.text(605, 372, 'One-off task', { size: 20, weight: 700, color: INK.orange, anchor: 'middle' })
  s.text(605, 400, 'no service', { size: 15, color: MUTED, anchor: 'middle' })
  s.box(522, 418, 166, 84, 'black')
  s.text(605, 452, 'container: api', { size: 16, anchor: 'middle' })
  s.text(605, 480, 'npm run migrate', { size: 15, anchor: 'middle', color: MUTED })
  s.text(605, 540, 'runs, exits,', { size: 16, anchor: 'middle' })
  s.text(605, 564, 'exit code 0', { size: 16, anchor: 'middle' })
  s.text(605, 600, 'then STOPPED', { size: 16, anchor: 'middle', color: MUTED })

  // Where the tasks get CPU and memory.
  s.box(54, 830, 652, 128, 'black')
  s.text(380, 864, 'Capacity: where every task gets its CPU and memory', { size: 18, weight: 700, anchor: 'middle' })
  s.text(380, 898, 'Fargate: AWS’s machines, nothing for you to see', { size: 17, anchor: 'middle' })
  s.text(380, 930, 'or EC2 instances in an Auto Scaling group', { size: 17, anchor: 'middle' })

  // Arrows last, so the cards they cross never cover them.
  s.arrow(270, 174, 230, 330, 'violet')
  s.text(272, 254, 'service runs', { size: 17, color: INK.violet })
  s.text(272, 276, '3 copies of it', { size: 17, color: INK.violet })
  s.arrow(530, 174, 610, 330, 'orange')
  s.text(650, 244, 'run-task:', { size: 17, color: INK.orange, anchor: 'middle' })
  s.text(650, 266, 'one copy, once', { size: 17, color: INK.orange, anchor: 'middle' })

  return s.svg('Inside ECS: the cluster holds a service with three tasks and a one-off task; each task holds a container. The task definition is a recipe outside, which the service and run-task start tasks from. Capacity comes from Fargate or an Auto Scaling group.')
}

mkdirSync(OUT, { recursive: true })
writeFileSync(join(OUT, 'ecs-nesting.svg'), ecsNesting())
console.log('figures: ecs-nesting.svg')
