import { useEffect } from 'react'

/**
 * Reveal-on-scroll for `.reveal` elements. Each marketing page calls this in
 * its own effect, so navigating between the tabbed pages re-arms the observer
 * for the freshly-mounted content.
 */
export function useReveal() {
  useEffect(() => {
    const els = document.querySelectorAll('.reveal')
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) {
            e.target.classList.add('shown')
            io.unobserve(e.target)
          }
        }
      },
      { threshold: 0.18 },
    )
    els.forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [])
}
