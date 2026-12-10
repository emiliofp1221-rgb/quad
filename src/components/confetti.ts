/**
 * A single restrained confetti burst for genuinely celebratory moments
 * (an acceptance, a commitment). Honors prefers-reduced-motion.
 */
const COLORS = ['#3d6a4e', '#c05b36', '#d9a03f', '#5f88a8', '#7d5a78', '#f6f4ee']

export function confettiBurst() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

  const canvas = document.createElement('canvas')
  canvas.style.cssText =
    'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:200'
  canvas.width = window.innerWidth * devicePixelRatio
  canvas.height = window.innerHeight * devicePixelRatio
  document.body.appendChild(canvas)
  const ctx = canvas.getContext('2d')!
  ctx.scale(devicePixelRatio, devicePixelRatio)

  const W = window.innerWidth
  const H = window.innerHeight
  const N = 120
  const parts = Array.from({ length: N }, () => {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.4
    const speed = 7 + Math.random() * 9
    return {
      x: W / 2 + (Math.random() - 0.5) * 120,
      y: H * 0.62,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      w: 5 + Math.random() * 5,
      h: 8 + Math.random() * 6,
      rot: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.3,
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
      wobble: Math.random() * Math.PI * 2,
    }
  })

  const start = performance.now()
  const DURATION = 1900

  function frame(now: number) {
    const t = now - start
    ctx.clearRect(0, 0, W, H)
    if (t > DURATION) {
      canvas.remove()
      return
    }
    const fade = t > DURATION - 500 ? (DURATION - t) / 500 : 1
    for (const p of parts) {
      p.vy += 0.32
      p.vx *= 0.99
      p.x += p.vx + Math.sin((p.wobble += 0.08)) * 0.6
      p.y += p.vy
      p.rot += p.vr
      ctx.save()
      ctx.globalAlpha = fade
      ctx.translate(p.x, p.y)
      ctx.rotate(p.rot)
      ctx.fillStyle = p.color
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * (0.6 + 0.4 * Math.sin(p.wobble)))
      ctx.restore()
    }
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}
