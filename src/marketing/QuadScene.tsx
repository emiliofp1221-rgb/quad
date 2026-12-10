import { memo } from 'react'

/**
 * The Quad — a flat-illustrated campus scene.
 * Layer groups carry classes the parent animates (clouds, flag, trees, people).
 *
 * The six tour stops are the buildings themselves: each is wrapped in <Spot>,
 * which adds a transparent hit area, a hover/active lift, a pool of gold light
 * at its base, and a floating name tag. Everything else in the scene is inert
 * (see `pointer-events` in marketing.css), so draw order can't steal a click.
 */

interface SpotProps {
  id: string
  label: string
  /** transparent click target: [x, y, width, height] */
  hit: [number, number, number, number]
  /** pool of light at the base: [cx, cy, rx, ry] */
  glow: [number, number, number, number]
  /** name tag anchor: [x, y] — only for stops whose art carries no sign */
  tag?: [number, number]
  active: boolean
  onSelect: (id: string) => void
  children: React.ReactNode
}

function Spot({ id, label, hit, glow, tag, active, onSelect, children }: SpotProps) {
  const [hx, hy, hw, hh] = hit
  const [gx, gy, grx, gry] = glow
  return (
    <g
      className={`q-spot ${active ? 'is-active' : ''}`}
      data-spot={id}
      role="button"
      tabIndex={0}
      aria-pressed={active}
      aria-label={label}
      onClick={() => onSelect(id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect(id)
        }
      }}
    >
      <ellipse className="q-spot-glow" cx={gx} cy={gy} rx={grx} ry={gry} />
      <g className="q-spot-art">{children}</g>
      <rect className="q-spot-hit" x={hx} y={hy} width={hw} height={hh} fill="transparent" />
      <rect className="q-spot-focus" x={hx} y={hy} width={hw} height={hh} rx="10" />
      {tag && (
        <text className="q-spot-tag" x={tag[0]} y={tag[1]} textAnchor="middle">
          {label}
        </text>
      )}
    </g>
  )
}

export interface QuadSceneProps {
  /** id of the tour stop currently showing in the dock */
  active?: string
  onSelect?: (id: string) => void
  /** id → display name, so the scene and the tour copy stay in sync */
  labels?: Record<string, string>
}

function QuadSceneInner({ active, onSelect, labels = {} }: QuadSceneProps) {
  const spot = (id: string) => ({
    id,
    label: labels[id] ?? id,
    active: active === id,
    onSelect: onSelect ?? (() => {}),
  })

  return (
    <svg
      className="quad-svg"
      viewBox="0 0 1200 640"
      role="group"
      aria-label="Illustration of a college quad: a library, admissions hall, and student center around a green lawn where students and families walk together. Choose a building to read about that part of Quad."
      preserveAspectRatio="xMidYMax meet"
    >
      <defs>
        <linearGradient id="skyG" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f3ede0" />
          <stop offset="1" stopColor="#ece7d8" />
        </linearGradient>
        <linearGradient id="lawnG" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#5d8a68" />
          <stop offset="1" stopColor="#4a7757" />
        </linearGradient>
      </defs>

      {/* sky */}
      <rect x="0" y="0" width="1200" height="420" fill="url(#skyG)" />

      {/* sun */}
      <circle cx="1010" cy="86" r="34" fill="#f0b429" opacity="0.85" />
      <circle cx="1010" cy="86" r="46" fill="#f0b429" opacity="0.16" />

      {/* clouds */}
      <g className="q-cloud q-cloud-1" fill="#faf8f1" opacity="0.9">
        <ellipse cx="180" cy="80" rx="58" ry="16" />
        <ellipse cx="222" cy="68" rx="38" ry="13" />
      </g>
      <g className="q-cloud q-cloud-2" fill="#faf8f1" opacity="0.75">
        <ellipse cx="620" cy="52" rx="46" ry="13" />
        <ellipse cx="656" cy="42" rx="30" ry="10" />
      </g>
      <g className="q-cloud q-cloud-3" fill="#faf8f1" opacity="0.6">
        <ellipse cx="890" cy="120" rx="40" ry="11" />
      </g>

      {/* birds */}
      <g className="q-birds" stroke="#5f5949" strokeWidth="2.4" strokeLinecap="round" fill="none" opacity="0.7">
        <path d="M300 120 q7 -8 14 0 M314 120 q7 -8 14 0" />
        <path d="M350 100 q6 -7 12 0 M362 100 q6 -7 12 0" />
      </g>

      {/* distant treeline */}
      <path
        d="M0 330 Q80 300 170 322 T380 318 T600 326 T820 314 T1040 324 T1200 316 V420 H0 Z"
        fill="#7a9a7c"
        opacity="0.5"
      />

      {/* ================= GROUND =================
          Drawn before the buildings, so the horizon never cuts across a facade. */}
      <rect x="0" y="340" width="1200" height="300" fill="url(#lawnG)" />
      <ellipse cx="600" cy="352" rx="720" ry="34" fill="#67936f" opacity="0.55" />

      {/* paths: classic quad X + center circle */}
      <g fill="#e8dfc6">
        <path d="M70 640 Q400 480 560 420 L640 420 Q800 480 1130 640 L1010 640 Q760 500 620 452 L580 452 Q440 500 190 640 Z" />
        <ellipse cx="600" cy="436" rx="86" ry="26" />
        <path d="M560 420 h80 l14 -78 h-108 Z" opacity="0.9" />
      </g>

      {/* ================= LIBRARY (center, back) ================= */}
      <Spot {...spot('library')} hit={[466, 112, 268, 236]} glow={[600, 346, 152, 17]}>
        {/* steps */}
        <rect x="470" y="330" width="260" height="14" rx="3" fill="#cfc7b2" />
        <rect x="482" y="318" width="236" height="14" rx="3" fill="#d9d2bf" />
        {/* body */}
        <rect x="492" y="176" width="216" height="146" rx="4" fill="#e3dcc8" />
        {/* pediment */}
        <path d="M480 176 L600 118 L720 176 Z" fill="#d9d2bf" />
        <path d="M498 176 L600 127 L702 176 Z" fill="#efe9d9" />
        <circle cx="600" cy="158" r="13" fill="#faf8f3" stroke="#a06e05" strokeWidth="3" />
        <path d="M600 158 L600 149 M600 158 L606 161" stroke="#5f5949" strokeWidth="2.4" strokeLinecap="round" />
        {/* columns */}
        {[512, 548, 584, 620, 656, 692].map((cx) => (
          <rect key={cx} x={cx - 7} y="192" width="14" height="126" rx="4" fill="#f2edde" />
        ))}
        {/* door */}
        <rect x="583" y="266" width="34" height="52" rx="4" fill="#6b5747" />
        <rect x="587" y="272" width="26" height="40" rx="3" fill="#8a7360" />
        {/* banner */}
        <g className="q-banner">
          <path d="M540 210 Q600 226 660 210 L660 238 Q600 254 540 238 Z" fill="#1f5e47" />
          <text x="600" y="232" textAnchor="middle" fontFamily="'Newsreader Variable', Georgia, serif" fontSize="17" fontStyle="italic" fill="#faf8f3">
            Library
          </text>
        </g>
      </Spot>

      {/* ================= ADMISSIONS HALL (left) ================= */}
      <Spot {...spot('admissions')} hit={[44, 86, 262, 264]} glow={[175, 350, 142, 17]}>
        <rect x="60" y="222" width="230" height="126" rx="5" fill="#b9694a" />
        <rect x="60" y="222" width="230" height="10" fill="#a3553a" />
        {/* roof */}
        <path d="M48 224 L175 168 L302 224 Z" fill="#8f4a33" />
        {/* clock tower */}
        <rect x="152" y="112" width="46" height="70" rx="4" fill="#b9694a" />
        <path d="M146 114 L175 92 L204 114 Z" fill="#8f4a33" />
        <circle cx="175" cy="140" r="14" fill="#faf8f3" stroke="#8f4a33" strokeWidth="3" />
        <path d="M175 140 L175 131 M175 140 L181 144" stroke="#5f5949" strokeWidth="2.2" strokeLinecap="round" />
        {/* windows */}
        {[86, 130, 216, 260].map((wx) => (
          <g key={wx}>
            <rect x={wx} y="244" width="26" height="34" rx="3" fill="#f2e3d4" />
            <path d={`M${wx + 13} 244 V278 M${wx} 261 H${wx + 26}`} stroke="#a3553a" strokeWidth="2" />
          </g>
        ))}
        {/* door + awning */}
        <rect x="160" y="296" width="30" height="52" rx="3" fill="#5f4a3d" />
        <path d="M150 296 h50 l-6 -14 h-38 Z" fill="#f0b429" />
        {/* sign */}
        <rect x="106" y="196" width="138" height="22" rx="6" fill="#faf8f3" />
        <text x="175" y="212" textAnchor="middle" fontFamily="'Newsreader Variable', Georgia, serif" fontSize="13.5" fontStyle="italic" fill="#8f4a33">
          Admissions Hall
        </text>
      </Spot>

      {/* ================= STUDENT CENTER (right) ================= */}
      <Spot {...spot('center')} hit={[896, 158, 262, 192]} glow={[1027, 350, 142, 17]}>
        <rect x="912" y="216" width="230" height="132" rx="5" fill="#e0d6bd" />
        <path d="M900 218 L1027 164 L1154 218 Z" fill="#c9bd9e" />
        {/* big arched window */}
        <path d="M990 250 a38 38 0 0 1 76 0 v98 h-76 Z" fill="#f6efe0" stroke="#c9bd9e" strokeWidth="3" />
        <path d="M1028 214 V348 M990 288 h76" stroke="#c9bd9e" strokeWidth="3" />
        {/* side windows */}
        <rect x="934" y="252" width="26" height="32" rx="3" fill="#f6efe0" />
        <rect x="1096" y="252" width="26" height="32" rx="3" fill="#f6efe0" />
        {/* door */}
        <rect x="938" y="306" width="26" height="42" rx="3" fill="#6b5747" />
        {/* pennant string */}
        <g className="q-pennants">
          <path d="M918 236 Q1028 268 1140 236" stroke="#5f5949" strokeWidth="1.6" fill="none" />
          {[
            [948, 244, '#cf4f2b'],
            [986, 252, '#f0b429'],
            [1026, 255, '#1f5e47'],
            [1066, 252, '#2a7fb8'],
            [1104, 244, '#7d5a78'],
          ].map(([px, py, c], i) => (
            <path key={i} d={`M${px} ${py} l8 2 l-6 12 Z`} fill={c as string} />
          ))}
        </g>
        <rect x="962" y="188" width="132" height="22" rx="6" fill="#1f5e47" />
        <text x="1028" y="204" textAnchor="middle" fontFamily="'Newsreader Variable', Georgia, serif" fontSize="13.5" fontStyle="italic" fill="#faf8f3">
          Student Center
        </text>
      </Spot>

      {/* flagpole on the circle */}
      <Spot {...spot('flag')} hit={[572, 322, 96, 116]} glow={[599, 434, 48, 11]} tag={[599, 304]}>
        <g className="q-flagwrap">
          <rect x="597" y="330" width="5" height="102" rx="2.5" fill="#8a8677" />
          <circle cx="599.5" cy="327" r="5" fill="#f0b429" />
          {/* The cloth and the mark it carries have to wave as one piece — the
              wave transform lives on this group, not on the path, or the mark
              stays pinned in place while the flag moves out from under it.
              Radius and rows are sized to clear the bottom curve, which dips
              to y≈361.5 across the mark's span. */}
          <g className="q-flag">
            <path d="M602 334 q30 4 56 -2 l0 26 q-26 6 -56 2 Z" fill="#1f5e47" />
            <circle cx="619" cy="343" r="4" fill="#faf8f3" />
            <circle cx="631" cy="343" r="4" fill="#faf8f3" opacity="0.75" />
            <circle cx="619" cy="355" r="4" fill="#faf8f3" opacity="0.75" />
            <circle cx="631" cy="355" r="4" fill="#f0b429" />
          </g>
        </g>
      </Spot>

      {/* bulletin kiosk (left lawn) */}
      <Spot {...spot('kiosk')} hit={[286, 392, 140, 124]} glow={[356, 514, 80, 12]} tag={[356, 378]}>
        <rect x="306" y="452" width="10" height="60" fill="#6b5747" />
        <rect x="396" y="452" width="10" height="60" fill="#6b5747" />
        <rect x="296" y="418" width="120" height="44" rx="6" fill="#f2edde" stroke="#6b5747" strokeWidth="4" />
        <path d="M290 420 L356 396 L422 420 Z" fill="#8f4a33" />
        {/* pinned notes */}
        <rect x="306" y="426" width="22" height="14" rx="2" fill="#f0b429" transform="rotate(-4 317 433)" />
        <rect x="336" y="428" width="22" height="14" rx="2" fill="#2a7fb8" transform="rotate(3 347 435)" />
        <rect x="366" y="425" width="22" height="14" rx="2" fill="#cf4f2b" transform="rotate(-2 377 432)" />
        <rect x="322" y="444" width="26" height="12" rx="2" fill="#7d5a78" transform="rotate(2 335 450)" />
      </Spot>

      {/* aid office hut (right lawn) */}
      <Spot {...spot('aid')} hit={[798, 398, 148, 118]} glow={[872, 514, 84, 12]}>
        <rect x="812" y="436" width="120" height="76" rx="5" fill="#d3c8ab" />
        <path d="M802 438 L872 404 L942 438 Z" fill="#a3553a" />
        <rect x="828" y="456" width="24" height="26" rx="3" fill="#f6efe0" />
        <rect x="884" y="456" width="24" height="26" rx="3" fill="#f6efe0" />
        <rect x="858" y="470" width="22" height="42" rx="3" fill="#6b5747" />
        <rect x="826" y="416" width="92" height="18" rx="5" fill="#faf8f3" />
        <text x="872" y="429" textAnchor="middle" fontFamily="'Newsreader Variable', Georgia, serif" fontSize="11.5" fontStyle="italic" fill="#8f4a33">
          Financial Aid
        </text>
      </Spot>

      {/* trees */}
      {(
        [
          [452, 392, 1.0],
          [762, 386, 0.92],
          [96, 428, 1.15],
          [1108, 424, 1.1],
          [252, 380, 0.8],
        ] as const
      ).map(([tx, ty, s], i) => (
        <g key={i} className={`q-tree q-tree-${(i % 3) + 1}`} transform={`translate(${tx} ${ty}) scale(${s})`}>
          <rect x="-5" y="26" width="10" height="34" rx="4" fill="#6b5747" />
          <ellipse cx="0" cy="6" rx="34" ry="30" fill="#39664c" />
          <ellipse cx="-18" cy="16" rx="22" ry="18" fill="#417257" />
          <ellipse cx="18" cy="14" rx="20" ry="17" fill="#184b3a" />
        </g>
      ))}

      {/* ============ people (drawn as simple warm figures) ============ */}
      {/* student + parent walking together */}
      <g className="q-walkers">
        <g transform="translate(392 528)">
          {/* parent */}
          <ellipse cx="0" cy="42" rx="16" ry="4" fill="#184b3a" opacity="0.35" />
          <path d="M-6 12 Q0 6 6 12 L8 36 Q0 40 -8 36 Z" fill="#cf4f2b" />
          <circle cx="0" cy="2" r="8.5" fill="#c98d68" />
          <path d="M-8 0 a8.5 8.5 0 0 1 16 0 q-4 -5 -8 -5 t-8 5" fill="#4a3527" />
          {/* student */}
          <g transform="translate(26 6)">
            <ellipse cx="0" cy="38" rx="14" ry="4" fill="#184b3a" opacity="0.35" />
            <path d="M-6 10 Q0 5 6 10 L7 33 Q0 36 -7 33 Z" fill="#2a7fb8" />
            <circle cx="0" cy="0" r="7.5" fill="#8a5c3c" />
            <path d="M-7.5 -2 a7.5 7.5 0 0 1 15 0 q-4 -4.5 -7.5 -4.5 t-7.5 4.5" fill="#1a170f" />
            {/* backpack */}
            <rect x="5" y="10" width="8" height="13" rx="3" fill="#f0b429" />
          </g>
        </g>
      </g>

      {/* counselor waving near center */}
      <g className="q-waver">
        <g transform="translate(700 470)">
          <ellipse cx="0" cy="40" rx="15" ry="4" fill="#184b3a" opacity="0.35" />
          <path d="M-6 11 Q0 5 6 11 L7 34 Q0 38 -7 34 Z" fill="#7d5a78" />
          <circle cx="0" cy="1" r="8" fill="#e0ac86" />
          <path d="M-8 -1 a8 8 0 0 1 16 0 q-8 -6 -16 0" fill="#6e6a60" />
          <path className="q-arm" d="M6 14 Q14 6 18 -2" stroke="#7d5a78" strokeWidth="5" strokeLinecap="round" fill="none" />
        </g>
      </g>

      {/* picnic pair on lawn */}
      <g transform="translate(506 500)">
        <ellipse cx="14" cy="16" rx="34" ry="9" fill="#f0b429" opacity="0.5" />
        <circle cx="0" cy="0" r="7" fill="#8a5c3c" />
        <path d="M-7 2 Q0 -3 7 2 L7 14 H-7 Z" fill="#1f5e47" />
        <circle cx="28" cy="2" r="7" fill="#c98d68" />
        <path d="M21 4 Q28 -1 35 4 L35 15 H21 Z" fill="#f0b429" />
      </g>

      {/* dog */}
      <g className="q-dog" transform="translate(760 560)">
        <ellipse cx="0" cy="12" rx="12" ry="3" fill="#184b3a" opacity="0.3" />
        <rect x="-11" y="-2" width="22" height="10" rx="5" fill="#a3866a" />
        <circle cx="12" cy="-4" r="6" fill="#a3866a" />
        <path d="M15 -9 l3 -4 M9 -9 l-2 -4" stroke="#a3866a" strokeWidth="3" strokeLinecap="round" />
        <path className="q-tail" d="M-11 0 q-6 -3 -7 -8" stroke="#a3866a" strokeWidth="3.5" strokeLinecap="round" fill="none" />
      </g>
    </svg>
  )
}

export const QuadScene = memo(QuadSceneInner)
