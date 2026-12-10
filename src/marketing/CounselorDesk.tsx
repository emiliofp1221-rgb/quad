import { memo } from 'react'

/**
 * The Counselor's Desk — a flat-illustrated interior, sibling to the student
 * page's campus (QuadScene) but moved indoors: a warm oak desk under an arched
 * window whose light travels through the day as the tour advances. The five
 * tour stops are real desk objects — the folder stack (roster), the open draft
 * (margins), the letter tray (review queue), the standing calendar (deadlines),
 * and the pinned price note (Plus) — wearing the campus scene's exact
 * interaction grammar: hover lift, gold glow pool, floating italic name tag,
 * dashed-gold focus ring, click drives the copy dock below.
 *
 * `data-time` on the svg root (morning / noon / afternoon / dusk, keyed to the
 * active stop) drives the wall, window sky, sun position, clock hands, and the
 * dusk-only lamp glow — all CSS transitions on `.cd-*` classes in marketing.css.
 * The washes are additive and light; the field never darkens (the old dark
 * console is exactly what this scene replaces).
 */

const STOP_TIME: Record<string, string> = {
  roster: 'morning',
  margins: 'noon',
  queue: 'afternoon',
  deadlines: 'dusk',
  plus: 'noon',
}

interface SpotProps {
  id: string
  label: string
  /** transparent click target: [x, y, width, height] */
  hit: [number, number, number, number]
  /** pool of light at the base: [cx, cy, rx, ry] */
  glow: [number, number, number, number]
  /** name tag anchor: [x, y] */
  tag?: [number, number]
  active: boolean
  onSelect: (id: string) => void
  children: React.ReactNode
}

/* Same Spot wrapper as QuadScene — duplicated rather than extracted so the
   student scene stays byte-for-byte untouched. */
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

export interface CounselorDeskProps {
  /** id of the tour stop currently showing in the dock */
  active?: string
  onSelect?: (id: string) => void
  /** id → display name, so the scene and the tour copy stay in sync */
  labels?: Record<string, string>
}

const SANS = "'Hanken Grotesk Variable', system-ui, sans-serif"
const MONO = "'JetBrains Mono Variable', ui-monospace, monospace"

function CounselorDeskInner({ active, onSelect, labels = {} }: CounselorDeskProps) {
  const spot = (id: string) => ({
    id,
    label: labels[id] ?? id,
    active: active === id,
    onSelect: onSelect ?? (() => {}),
  })

  return (
    <svg
      className="quad-svg desk-svg"
      viewBox="0 0 1200 640"
      data-time={STOP_TIME[active ?? ''] ?? 'morning'}
      role="group"
      aria-label="Illustration of a counselor's desk: a stack of student folders, an essay open for margin feedback, a letter tray of drafts waiting for review, a calendar of each student's next deadline, and a pinned note with the price. Sunlight from the window moves through the day. Choose an object to read about that part of Quad."
      preserveAspectRatio="xMidYMax meet"
    >
      {/* ================= WALL ================= */}
      <rect className="cd-wall" x="0" y="0" width="1200" height="172" />
      <rect x="0" y="164" width="1200" height="4" fill="#0d2a21" opacity="0.05" />

      {/* arched window */}
      <path
        d="M78 168 L78 84 Q78 8 194 8 Q310 8 310 84 L310 168 Z"
        fill="#d8cbaa"
      />
      <path
        className="cd-winsky"
        d="M92 168 L92 88 Q92 22 194 22 Q296 22 296 88 L296 168 Z"
      />
      {/* sun — CSS moves it through the day */}
      <g className="cd-sunwrap">
        <g className="cd-sun">
          <circle cx="140" cy="110" r="24" fill="#f0b429" opacity="0.16" />
          <circle cx="140" cy="110" r="15" fill="#f0b429" opacity="0.85" />
        </g>
      </g>
      {/* a far treeline through the glass, so it reads as outdoors */}
      <path
        d="M92 150 Q130 132 170 146 T250 142 T296 148 L296 168 L92 168 Z"
        fill="#7a9a7c"
        opacity="0.35"
      />
      {/* mullions */}
      <rect x="190" y="26" width="8" height="142" fill="#d8cbaa" />
      <rect x="92" y="92" width="204" height="8" fill="#d8cbaa" />
      {/* sill */}
      <rect x="66" y="162" width="256" height="12" rx="4" fill="#cfc2a4" />

      {/* wall clock — hands turn with the tour */}
      <g>
        <circle cx="870" cy="80" r="34" fill="#fffdf8" stroke="#cfc2a4" strokeWidth="6" />
        {[0, 90, 180, 270].map((a) => (
          <rect
            key={a}
            x="868.6"
            y="52"
            width="2.8"
            height="7"
            rx="1.4"
            fill="#857e6d"
            transform={`rotate(${a} 870 80)`}
          />
        ))}
        <rect className="cd-hand-h" x="867.8" y="62" width="4.4" height="20" rx="2.2" fill="#443f33" />
        <rect className="cd-hand-m" x="868.4" y="54" width="3.2" height="28" rx="1.6" fill="#5f5949" />
        <circle cx="870" cy="80" r="3" fill="#443f33" />
      </g>

      {/* brass desk lamp (back right) — its glow arrives at dusk */}
      <g>
        <ellipse cx="1096" cy="186" rx="40" ry="8" fill="#a06e05" opacity="0.85" />
        <rect x="1091" y="112" width="10" height="74" rx="5" fill="#a06e05" />
        <path d="M1096 116 Q1078 84 1032 92" stroke="#a06e05" strokeWidth="9" strokeLinecap="round" fill="none" />
        <path d="M1052 74 L1010 104 L1042 126 L1070 92 Z" fill="#c9962e" />
        <path d="M1052 74 L1010 104 L1024 114 L1060 82 Z" fill="#a06e05" />
      </g>

      {/* ================= DESK ================= */}
      <rect className="cd-desk" x="0" y="168" width="1200" height="472" fill="#ecd9b4" />
      <rect x="0" y="168" width="1200" height="10" fill="#d9c49f" />
      <path d="M0 330 H1200 M0 492 H1200" stroke="#dfc99e" strokeWidth="2" opacity="0.6" />
      {/* pool of window light on the wood */}
      <path className="cd-beam" d="M96 178 L292 178 L352 306 L44 306 Z" />
      {/* dusk lamp glow — under the desk objects so they sit in its light */}
      <ellipse className="cd-lampglow" cx="990" cy="230" rx="190" ry="80" fill="#f0b429" />

      {/* potted plant on the back edge */}
      <g className="cd-plant-wrap">
        <g className="cd-plant">
          <ellipse cx="382" cy="112" rx="30" ry="26" fill="#417257" />
          <ellipse cx="362" cy="128" rx="20" ry="16" fill="#39664c" />
          <ellipse cx="402" cy="126" rx="18" ry="15" fill="#184b3a" />
          <path d="M382 132 V148" stroke="#39664c" strokeWidth="4" />
        </g>
        <path d="M360 146 L404 146 L398 178 L366 178 Z" fill="#b9694a" />
        <rect x="356" y="142" width="52" height="10" rx="3" fill="#a3553a" />
      </g>

      {/* ============ THE FOLDER STACK (roster) ============ */}
      <Spot {...spot('roster')} hit={[60, 188, 278, 258]} glow={[200, 432, 140, 16]} tag={[200, 196]}>
        <ellipse cx="202" cy="424" rx="126" ry="11" fill="#0d2a21" opacity="0.08" />
        {/* bottom → top */}
        <g>
          <rect x="90" y="368" width="226" height="50" rx="7" fill="#e7d3a6" />
          <text x="106" y="398" fontFamily={SANS} fontSize="13.5" fontWeight="600" fill="#5f5949">
            Amara J.
          </text>
        </g>
        <g>
          <rect x="82" y="318" width="232" height="52" rx="7" fill="#eddcb2" />
          <text x="98" y="349" fontFamily={SANS} fontSize="13.5" fontWeight="600" fill="#5f5949">
            Sofia R.
          </text>
        </g>
        <g>
          <rect x="86" y="266" width="236" height="52" rx="7" fill="#f2e3c4" />
          <text x="102" y="297" fontFamily={SANS} fontSize="13.5" fontWeight="600" fill="#5f5949">
            Leo P.
          </text>
        </g>
        <g transform="rotate(-1.4 200 240)">
          <g className="cd-tab cd-tab1">
            <rect x="96" y="198" width="58" height="18" rx="4" fill="#cf4f2b" />
            <text x="125" y="210.5" textAnchor="middle" fontFamily={MONO} fontSize="8.5" fill="#fffdf8">
              BEHIND
            </text>
          </g>
          <rect x="78" y="214" width="240" height="54" rx="7" fill="#f8ecd2" />
          <text x="96" y="246" fontFamily={SANS} fontSize="14" fontWeight="600" fill="#443f33">
            Marcus D.
          </text>
        </g>
        {/* the lower folders' tabs, drawn last so they peek out of the stack */}
        <g className="cd-tab cd-tab2">
          <rect x="244" y="252" width="58" height="18" rx="4" fill="#f0b429" />
          <text x="273" y="264.5" textAnchor="middle" fontFamily={MONO} fontSize="8.5" fill="#6b4a05">
            DUE FRI
          </text>
        </g>
        <g className="cd-tab cd-tab3">
          <rect x="168" y="304" width="58" height="18" rx="4" fill="#2a7fb8" />
          <text x="197" y="316.5" textAnchor="middle" fontFamily={MONO} fontSize="8.5" fill="#fffdf8">
            REVIEW
          </text>
        </g>
        <g className="cd-tab cd-tab4">
          <rect x="232" y="354" width="60" height="18" rx="4" fill="#2f7350" />
          <text x="262" y="366.5" textAnchor="middle" fontFamily={MONO} fontSize="8.5" fill="#fffdf8">
            ON TRACK
          </text>
        </g>
        <text x="202" y="444" textAnchor="middle" fontFamily={MONO} fontSize="11" fill="#857e6d">
          +18 more
        </text>
      </Spot>

      {/* ============ THE OPEN DRAFT (margins) ============ */}
      <Spot {...spot('margins')} hit={[388, 186, 420, 288]} glow={[556, 462, 180, 16]} tag={[556, 196]}>
        <ellipse cx="552" cy="454" rx="150" ry="10" fill="#0d2a21" opacity="0.07" />
        <g transform="rotate(0.6 550 330)">
          <rect x="398" y="208" width="304" height="244" rx="6" fill="#fffdf8" stroke="#eee7d6" strokeWidth="1.5" />
          {/* written lines */}
          <rect x="420" y="238" width="182" height="5" rx="2.5" fill="#b9b19d" />
          <rect x="420" y="256" width="248" height="5" rx="2.5" fill="#b9b19d" />
          <rect x="420" y="274" width="222" height="5" rx="2.5" fill="#b9b19d" />
          {/* the highlighted sentence */}
          <rect className="cd-hl" x="418" y="288" width="248" height="17" rx="3" fill="#f0b429" opacity="0.3" />
          <rect x="418" y="304" width="248" height="2.5" rx="1.25" fill="#f0b429" />
          <rect x="420" y="294" width="244" height="5" rx="2.5" fill="#857e6d" />
          <rect x="420" y="322" width="238" height="5" rx="2.5" fill="#b9b19d" />
          <rect x="420" y="340" width="198" height="5" rx="2.5" fill="#b9b19d" />
          <rect x="420" y="358" width="230" height="5" rx="2.5" fill="#b9b19d" />
        </g>
        {/* thread from the sentence to the note */}
        <path
          d="M666 296 Q690 288 706 284"
          stroke="#cf4f2b"
          strokeWidth="2"
          strokeDasharray="2 6"
          strokeLinecap="round"
          fill="none"
          opacity="0.75"
        />
        {/* margin note */}
        <g transform="translate(-8 0)">
          <g className="cd-note">
          <rect x="702" y="254" width="156" height="84" rx="8" fill="#ffffff" stroke="#e6e1d5" strokeWidth="1.5" />
          <rect x="702" y="254" width="4" height="84" rx="2" fill="#79b28c" />
          <circle cx="726" cy="282" r="11" fill="#184b3a" />
          <text x="726" y="285.5" textAnchor="middle" fontFamily={SANS} fontSize="8" fontWeight="700" fill="#fffdf8">
            You
          </text>
          <text x="744" y="279" fontFamily={SANS} fontSize="12.5" fill="#443f33">
            Lead with this
          </text>
          <text x="744" y="296" fontFamily={SANS} fontSize="12.5" fill="#443f33">
            line?
          </text>
          <rect className="cd-caret" x="776" y="286" width="2" height="12" fill="#de9b0a" />
          <text x="744" y="320" fontFamily={MONO} fontSize="9.5" fill="#857e6d">
            suggestion · v2
          </text>
          </g>
        </g>
        {/* the counselor's pen */}
        <g transform="rotate(-38 628 414)">
          <g className="cd-pen-in">
            <rect x="628" y="408" width="128" height="13" rx="6.5" fill="#1f5e47" />
            <rect x="712" y="408" width="8" height="13" fill="#133b2e" />
            <path d="M628 408 L604 412.5 Q600 414.5 604 416.5 L628 421 Z" fill="#c9962e" />
            <circle cx="609" cy="414.5" r="1.6" fill="#443f33" />
          </g>
        </g>
      </Spot>

      {/* ============ THE LETTER TRAY (queue) ============ */}
      <Spot {...spot('queue')} hit={[840, 186, 312, 232]} glow={[992, 408, 172, 16]} tag={[992, 194]}>
        <ellipse cx="992" cy="352" rx="156" ry="10" fill="#0d2a21" opacity="0.08" />
        {/* papers, bottom → top */}
        <rect x="866" y="302" width="260" height="32" rx="4" fill="#f4eedd" />
        <g>
          <rect x="860" y="270" width="266" height="32" rx="4" fill="#fbf7ec" />
          <circle cx="878" cy="286" r="8" fill="#b03f20" />
          <rect x="894" y="283" width="128" height="5" rx="2.5" fill="#c4bca6" />
        </g>
        <g>
          <rect x="854" y="234" width="272" height="36" rx="4" fill="#fffdf8" stroke="#eee7d6" strokeWidth="1.5" />
          <circle cx="874" cy="252" r="8" fill="#2a7fb8" />
          <text x="890" y="256.5" fontFamily={SANS} fontSize="12" fill="#5f5949">
            Sofia — “Why Us”
          </text>
          {/* the sign-off, stamped on the top sheet */}
          <g transform="rotate(-5 1064 251)">
            <g className="cd-stampmark-in">
              <rect x="1024" y="240" width="80" height="22" rx="4" fill="none" stroke="#1f5e47" strokeWidth="2" />
              <text x="1064" y="255" textAnchor="middle" fontFamily={MONO} fontSize="10" fontWeight="700" fill="#1f5e47">
                REVIEWED ✓
              </text>
            </g>
          </g>
        </g>
        {/* tray */}
        <rect x="846" y="330" width="292" height="18" rx="5" fill="#c9a86b" />
        <rect x="846" y="252" width="7" height="84" rx="3.5" fill="#b8955a" />
        <rect x="1131" y="252" width="7" height="84" rx="3.5" fill="#b8955a" />
        <text x="992" y="343.5" textAnchor="middle" fontFamily={MONO} fontSize="10" fill="#6b5747">
          IN · 3 waiting
        </text>
        {/* a new ask arriving */}
        <g className="cd-env">
          <g transform="rotate(9 1122 214)">
            <rect x="1096" y="198" width="52" height="34" rx="4" fill="#fffdf8" stroke="#e6e1d5" strokeWidth="1.5" />
            <path d="M1096 200 L1122 218 L1148 200" stroke="#2f7350" strokeWidth="2" fill="none" />
          </g>
        </g>
        {/* stamp + ink pad */}
        <g className="cd-stamp" transform="rotate(0 1104 400)">
          <circle cx="1104" cy="370" r="11" fill="#b0592f" />
          <rect x="1098" y="378" width="12" height="16" rx="3" fill="#8f4426" />
          <rect x="1086" y="392" width="36" height="12" rx="3" fill="#5f5949" />
        </g>
        <rect x="1008" y="392" width="62" height="15" rx="4" fill="#d8d2c2" />
        <rect x="1014" y="396" width="50" height="7" rx="3" fill="#0d2a21" />
      </Spot>

      {/* ============ THE CALENDAR (deadlines) ============ */}
      <Spot {...spot('deadlines')} hit={[656, 440, 296, 190]} glow={[802, 622, 160, 14]} tag={[802, 448]}>
        <ellipse cx="802" cy="614" rx="140" ry="9" fill="#0d2a21" opacity="0.08" />
        <rect x="668" y="464" width="268" height="148" rx="10" fill="#fffdf8" stroke="#eee7d6" strokeWidth="1.5" />
        <path d="M668 474 Q668 464 678 464 L926 464 Q936 464 936 474 L936 496 L668 496 Z" fill="#184b3a" />
        <text x="802" y="485" textAnchor="middle" fontFamily={MONO} fontSize="11" letterSpacing="3" fill="#faf8f3">
          NOVEMBER
        </text>
        {/* date grid */}
        {[0, 1, 2, 3].map((row) =>
          [0, 1, 2, 3, 4, 5, 6].map((col) => (
            <circle
              key={`${row}-${col}`}
              cx={700 + col * 34}
              cy={516 + row * 26}
              r="2.4"
              fill="#c4bca6"
            />
          )),
        )}
        {/* deadlines across the caseload */}
        <circle className="cd-pip cd-pip1" cx="836" cy="542" r="5" fill="#cf4f2b" />
        <circle className="cd-pip cd-pip2" cx="734" cy="568" r="5" fill="#f0b429" />
        <circle className="cd-pip cd-pip3" cx="904" cy="516" r="5" fill="#2a7fb8" />
        {/* the one about to slip, circled by hand */}
        <circle className="cd-ring" cx="836" cy="542" r="11" fill="none" stroke="#cf4f2b" strokeWidth="2.5" />
        {/* pennant string, echoing the student center */}
        <g className="cd-flags">
          <path d="M676 458 Q802 474 928 458" stroke="#857e6d" strokeWidth="1.5" fill="none" />
          <path d="M732 465 l9 2 l-7 13 Z" fill="#cf4f2b" />
          <path d="M800 468 l9 2 l-7 13 Z" fill="#f0b429" />
          <path d="M868 465 l9 2 l-7 13 Z" fill="#2a7fb8" />
        </g>
      </Spot>

      {/* ============ THE PINNED NOTE (plus) ============ */}
      <Spot {...spot('plus')} hit={[420, 486, 176, 140]} glow={[507, 618, 112, 13]} tag={[507, 482]}>
        <ellipse cx="507" cy="612" rx="92" ry="8" fill="#0d2a21" opacity="0.08" />
        <g transform="rotate(-3 507 555)">
          <g className="cd-sticky-in">
            <rect x="438" y="500" width="138" height="108" rx="4" fill="#f7d574" />
            <path d="M556 604 Q576 600 568 582 L576 608 Z" fill="#e0b94f" />
            <text x="507" y="540" textAnchor="middle" fontFamily={MONO} fontSize="14.5" fontWeight="700" fill="#4f4a3d">
              Free now
            </text>
            <text x="507" y="560" textAnchor="middle" fontFamily={MONO} fontSize="12.5" fill="#4f4a3d">
              through 2026–27
            </text>
            <text x="507" y="584" textAnchor="middle" fontFamily={MONO} fontSize="11.5" fill="#6b5c33">
              then $10 + $3/ea
            </text>
          </g>
        </g>
        <circle cx="507" cy="508" r="5.5" fill="#cf4f2b" />
        <circle cx="505.5" cy="506.5" r="1.8" fill="#f2b3a0" />
      </Spot>

      {/* the mug (inert charm) */}
      <g>
        <ellipse cx="284" cy="560" rx="46" ry="10" fill="#d9b98c" opacity="0.8" />
        <path className="cd-steam cd-steam1" d="M272 480 q7 -12 0 -24 q-7 -11 2 -22" stroke="#b3ac9a" strokeWidth="3" strokeLinecap="round" fill="none" />
        <path className="cd-steam cd-steam2" d="M294 486 q6 -10 0 -20 q-6 -10 2 -18" stroke="#b3ac9a" strokeWidth="2.5" strokeLinecap="round" fill="none" />
        <rect x="252" y="496" width="64" height="62" rx="10" fill="#184b3a" />
        <ellipse cx="284" cy="498" rx="32" ry="9" fill="#10382c" />
        <ellipse cx="284" cy="498" rx="25" ry="6.5" fill="#6b4a33" />
        <path d="M316 512 q26 14 0 34" stroke="#184b3a" strokeWidth="9" fill="none" />
      </g>

      {/* reading glasses, set down for the day */}
      <g transform="rotate(-8 1046 500)" opacity="0.9">
        <circle cx="1022" cy="500" r="14" fill="#faf8f3" fillOpacity="0.45" stroke="#857e6d" strokeWidth="2.5" />
        <circle cx="1070" cy="500" r="14" fill="#faf8f3" fillOpacity="0.45" stroke="#857e6d" strokeWidth="2.5" />
        <path d="M1036 498 Q1046 492 1056 498" stroke="#857e6d" strokeWidth="2.5" fill="none" />
        <path d="M1008 496 q-14 -4 -20 -12 M1084 496 q14 -4 20 -12" stroke="#857e6d" strokeWidth="2.5" fill="none" strokeLinecap="round" />
      </g>

      {/* time-of-day wash over the whole room */}
      <rect className="cd-wash" x="0" y="0" width="1200" height="640" />
    </svg>
  )
}

export const CounselorDesk = memo(CounselorDeskInner)
