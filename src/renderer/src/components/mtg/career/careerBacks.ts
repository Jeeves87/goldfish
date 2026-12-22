/**
 * Career card backs ("sleeves"): drawn as SVG, so they need no files and work
 * anywhere an image URL does — the pack opening, the binder, and the Forge
 * table (tableLook.backUrl understands `career:<id>`). Ids match BACKS in
 * src/main/careerEvents.ts, which owns prices and who can buy what.
 */

interface Design { a: string; b: string; ink: string; motif: 'oval' | 'rings' | 'waves' | 'leaf' | 'diamond' | 'sigil' | 'prism' | 'crest' | 'flame' }

const DESIGNS: Record<string, Design> = {
  classic: { a: '#5b3a1d', b: '#1f1309', ink: '#c8a46a', motif: 'oval' },
  arcane: { a: '#4c1d95', b: '#13072b', ink: '#c4b5fd', motif: 'rings' },
  ember: { a: '#9a3412', b: '#2a0a04', ink: '#fdba74', motif: 'flame' },
  tide: { a: '#0e5a8a', b: '#04192b', ink: '#7dd3fc', motif: 'waves' },
  verdant: { a: '#166534', b: '#05200f', ink: '#86efac', motif: 'leaf' },
  obsidian: { a: '#1c1917', b: '#050505', ink: '#d4af37', motif: 'diamond' },
  sigil: { a: '#312e81', b: '#0b0a24', ink: '#fde68a', motif: 'sigil' },
  prism: { a: '#0f172a', b: '#020617', ink: '#ffffff', motif: 'prism' },
  champion: { a: '#7f1d1d', b: '#1a0505', ink: '#fcd34d', motif: 'crest' }
}

function motif(d: Design): string {
  const s = `stroke="${d.ink}" fill="none" stroke-width="5"`
  switch (d.motif) {
    case 'oval': return `<ellipse cx="244" cy="340" rx="150" ry="215" fill="url(#g2)" opacity=".85"/>`
    case 'rings': return [70, 115, 160, 205].map((r) => `<circle cx="244" cy="340" r="${r}" ${s} opacity="${1.1 - r / 250}"/>`).join('') + `<circle cx="244" cy="340" r="22" fill="${d.ink}"/>`
    case 'waves': return [0, 1, 2, 3, 4, 5].map((i) => `<path d="M40 ${200 + i * 55} q50 -40 100 0 t100 0 t100 0 t100 0" ${s} opacity=".7"/>`).join('')
    case 'leaf': return `<path d="M244 120 C380 240 380 440 244 560 C108 440 108 240 244 120Z" ${s}/><path d="M244 140 L244 540" ${s}/>` + [0, 1, 2, 3].map((i) => `<path d="M244 ${230 + i * 70} l70 -40 M244 ${230 + i * 70} l-70 -40" ${s} opacity=".7"/>`).join('')
    case 'diamond': return `<path d="M244 110 L400 340 L244 570 L88 340Z" ${s}/><path d="M244 170 L360 340 L244 510 L128 340Z" stroke="${d.ink}" fill="${d.ink}" fill-opacity=".12" stroke-width="2"/>`
    case 'sigil': return `<circle cx="244" cy="340" r="170" ${s} opacity=".6"/><path d="M244 170 L244 510 M154 250 L334 430 M334 250 L154 430" ${s}/><path d="M204 210 Q244 120 284 210" ${s}/>`
    case 'prism': return `<defs><linearGradient id="rb" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#f43f5e"/><stop offset=".25" stop-color="#f59e0b"/><stop offset=".5" stop-color="#22c55e"/><stop offset=".75" stop-color="#3b82f6"/><stop offset="1" stop-color="#a855f7"/></linearGradient></defs><path d="M244 120 L420 460 L68 460Z" stroke="url(#rb)" fill="url(#rb)" fill-opacity=".18" stroke-width="7"/><path d="M244 120 L244 460" stroke="url(#rb)" stroke-width="3"/>`
    case 'crest': return `<path d="M244 140 L380 190 L360 420 Q244 540 128 420 L108 190Z" ${s}/><path d="M184 300 L224 340 L304 260" stroke="${d.ink}" fill="none" stroke-width="10"/><path d="M164 150 l20 -40 l30 30 l30 -40 l30 40 l30 -30 l20 40" ${s}/>`
    case 'flame': return `<path d="M244 560 C120 520 130 380 200 320 C200 380 230 400 240 400 C220 330 250 230 330 170 C310 260 380 300 360 420 C350 500 300 550 244 560Z" ${s}/>`
  }
}

const cache = new Map<string, string>()

export function careerBackUrl(id: string): string {
  const hit = cache.get(id)
  if (hit) return hit
  const d = DESIGNS[id] ?? DESIGNS.classic
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 488 680">
<defs><radialGradient id="g" cx=".5" cy=".5" r=".75"><stop offset="0" stop-color="${d.a}"/><stop offset="1" stop-color="${d.b}"/></radialGradient>
<radialGradient id="g2" cx=".5" cy=".5" r=".6"><stop offset="0" stop-color="${d.ink}"/><stop offset=".7" stop-color="${d.a}"/><stop offset="1" stop-color="${d.b}"/></radialGradient></defs>
<rect width="488" height="680" rx="24" fill="#0a0a0a"/><rect x="18" y="18" width="452" height="644" rx="14" fill="url(#g)"/>
<rect x="30" y="30" width="428" height="620" rx="10" fill="none" stroke="${d.ink}" stroke-opacity=".35" stroke-width="2"/>
${motif(d)}</svg>`
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  cache.set(id, url)
  return url
}
