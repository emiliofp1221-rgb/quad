import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, CheckCircle2, X } from 'lucide-react'
import { avatarColor, cls, initials } from '../lib/utils'

/* ---------------- Toasts ----------------

   EVERY ERROR IN QUAD USED TO WEAR A GREEN CHECKMARK. There was one ToastItem
   shape, no variant, `<CheckCircle2 />` hardcoded, and a 3200 ms dwell — across
   138 call sites of which roughly half report a failure. "Could not save" was
   ticked like a success and gone in three seconds. It misled a tester who was
   actively hunting for defects into filing two wrong findings; it will mislead
   anyone.

   Tone is explicit where a caller passes it and INFERRED otherwise. Inference
   is not laziness: Quad's failure copy is strongly house-styled ("Could not
   save", "Upload failed", "Message not sent"), so one table here corrects every
   existing call site at once — where hand-tagging 138 of them would have
   silently missed a few and left exactly the bug this is fixing. An explicit
   tone always wins; pass one for anything the table would misread. */

export type ToastTone = 'ok' | 'error'

interface ToastItem {
  id: number
  message: string
  tone: ToastTone
}

/** Quad's failure vocabulary. Checked against every literal passed to toast()
    in src/ as of 2026-07-30. Add to it rather than working around it. */
const FAILURE_PATTERNS: readonly RegExp[] = [
  /\b(could not|couldn['’]t|cannot|can['’]t|unable to)\b/i,
  /\bfail(ed|s|ure)?\b/i,
  /\b(not sent|didn['’]t|went wrong|no longer|too much to)\b/i,
  /^(only|sorry)\b/i,
]

export function inferTone(message: string): ToastTone {
  return FAILURE_PATTERNS.some((re) => re.test(message)) ? 'error' : 'ok'
}

/** A failure needs long enough to read and a way to keep it on screen; a
    success does not. */
const DWELL: Record<ToastTone, number> = { ok: 3200, error: 7000 }

const ToastContext = createContext<(message: string, tone?: ToastTone) => void>(() => {})

export function useToast() {
  return useContext(ToastContext)
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const idRef = useRef(0)

  const push = useCallback((message: string, tone?: ToastTone) => {
    const id = ++idRef.current
    const t = tone ?? inferTone(message)
    setToasts((list) => [...list, { id, message, tone: t }])
    setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), DWELL[t])
  }, [])

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.filter((x) => x.id !== id))
  }, [])

  return (
    <ToastContext.Provider value={push}>
      {children}
      {createPortal(
        <div className="toast-region" aria-live="polite">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={cls('toast', t.tone === 'error' && 'is-error')}
              // A failure interrupts; a confirmation waits its turn.
              role={t.tone === 'error' ? 'alert' : 'status'}
            >
              {t.tone === 'error' ? <AlertTriangle /> : <CheckCircle2 />}
              <span className="toast-text">{t.message}</span>
              {t.tone === 'error' && (
                <button
                  className="toast-x"
                  onClick={() => dismiss(t.id)}
                  aria-label="Dismiss"
                >
                  <X />
                </button>
              )}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  )
}

/* ---------------- Dialog ----------------

   Keyboard focus follows the modal-dialog pattern (#26, WCAG 2.4.3 / 2.1.2):
   on open, focus moves to the first control in the body or footer, before
   the header's Close (unless a child already took it with autoFocus, which
   is kept even when React replays the effect, #156); Tab and Shift+Tab wrap inside the open dialog; on
   close, focus goes back to whatever had it before. If focus ever ends up
   outside the dialog (e.g. a focused button became disabled), the next Tab
   brings it back in. Only the top-most dialog traps, so nesting is safe. */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
  'select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], ' +
  '[tabindex]:not([tabindex="-1"])'

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.tabIndex >= 0 && el.getClientRects().length > 0,
  )
}

const openDialogs: HTMLElement[] = []

export function Dialog({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
}) {
  const titleId = useId()
  const ref = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLDivElement>(null)
  // The control that first took focus inside (a child's autoFocus, #156).
  // When React replays this effect (StrictMode, or a reconnect), the cleanup
  // has just sent focus back to the opener, so the replay restores this one
  // rather than falling back to the first control.
  const initialRef = useRef<HTMLElement | null>(null)
  // Read during the first render, before any autoFocus child steals focus.
  // A Dialog opened from a Menu item would remember the item, which unmounts
  // with the menu; remember that menu's trigger instead (#67).
  const [opener] = useState(() => {
    if (typeof document === 'undefined') return null
    const active = document.activeElement as HTMLElement | null
    const popover = active?.closest('.menu')
    return (popover && menuTriggers.get(popover)) || active
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const focusTitle = () => {
      const t = titleRef.current
      if (!t) return
      t.tabIndex = -1
      t.focus()
    }
    openDialogs.push(el)
    const active = document.activeElement as HTMLElement | null
    if (active && active !== el && el.contains(active)) {
      initialRef.current = active
    } else {
      // Order of preference (#156): the control a child asked for, then the
      // first control in the body or footer, then the header's Close, then
      // the title. Tab order is unchanged; this only picks where focus starts.
      const kept = initialRef.current
      const head = el.querySelector<HTMLElement>(':scope > .dialog-head')
      const items = focusables(el)
      const target =
        (kept && kept.isConnected && items.includes(kept) ? kept : null) ??
        items.find((n) => !head?.contains(n)) ??
        items[0]
      if (target) {
        initialRef.current = target
        target.focus()
      } else focusTitle()
    }
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || openDialogs[openDialogs.length - 1] !== el) return
      const items = focusables(el)
      if (items.length === 0) {
        e.preventDefault()
        focusTitle()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement as HTMLElement | null
      const inside = !!active && el.contains(active)
      if (!inside || (e.shiftKey && active === first) || (!e.shiftKey && active === last)) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
      } else if (!items.includes(active!)) {
        // Focus is inside but on something not in the tab order (the title,
        // or a busy aria-disabled control): step from its position.
        const after = items.find(
          (n) => active!.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING,
        )
        const before = [...items]
          .reverse()
          .find((n) => active!.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_PRECEDING)
        e.preventDefault()
        ;(e.shiftKey ? (before ?? last) : (after ?? first)).focus()
      }
    }
    document.addEventListener('keydown', onTab)
    return () => {
      document.removeEventListener('keydown', onTab)
      const i = openDialogs.lastIndexOf(el)
      if (i >= 0) openDialogs.splice(i, 1)
      // Give focus back, unless the opener is gone or the user already moved on.
      const active = document.activeElement
      const lost = !active || active === document.body || el.contains(active)
      if (lost && opener && opener !== document.body && opener.isConnected) {
        opener.focus()
      }
    }
  }, [opener])

  return createPortal(
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={ref}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={wide ? { maxWidth: 640 } : undefined}
      >
        <div className="dialog-head">
          <div className="dialog-title" id={titleId} ref={titleRef}>
            {title}
          </div>
          <button className="btn-icon" onClick={onClose} aria-label="Close">
            <X />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}

/* ---------------- Dropdown menu ---------------- */

export function useClickOutside(onOutside: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOutside()
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [onOutside])
  return ref
}

/** Each open Menu popover → the trigger that opened it. Dialog reads it so a
    Dialog opened from a Menu item gives focus back to the trigger (#67). */
const menuTriggers = new WeakMap<Element, HTMLElement>()

/** Gap kept between an open menu and the viewport edge; matches .menu's max-width cap (100vw - 24px). */
const MENU_EDGE = 12

export function Menu({
  trigger,
  children,
  align = 'right',
}: {
  /** Render the trigger button; it must set aria-expanded={open}. */
  trigger: (open: boolean, toggle: () => void) => ReactNode
  children: (close: () => void) => ReactNode
  align?: 'left' | 'right'
}) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  /* A click outside is a mouse user moving on: close, but never pull focus
     back to the trigger (#64). */
  const skipRestore = useRef(false)
  const closeOutside = useCallback(() => {
    skipRestore.current = true
    setOpen(false)
  }, [])
  const ref = useClickOutside(closeOutside)
  const menuRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLElement | null>(null)
  const openedAt = useRef('')
  const wasOpen = useRef(false)

  const toggle = useCallback(() => {
    const wrap = ref.current
    const active = document.activeElement
    // The trigger is whatever the user pressed (it is in the wrapper, not the
    // menu); fall back to the wrapper's first focusable for browsers that
    // don't focus a clicked button.
    triggerRef.current =
      wrap && active instanceof HTMLElement && wrap.contains(active) && !menuRef.current?.contains(active)
        ? active
        : wrap
          ? (focusables(wrap)[0] ?? null)
          : null
    setOpen((o) => !o)
  }, [ref])

  /* Keyboard: Escape closes, and closing gives focus back to the trigger
     (#64). Same rule as Dialog's cleanup: only when focus was lost (it was
     on an item that just unmounted, so it is on <body>), only if the trigger
     is still on the page, and not when the chosen item navigated away. An
     item that opened a Dialog or focused a field has moved focus on purpose,
     so it is left there. */
  useEffect(() => {
    if (open) {
      wasOpen.current = true
      skipRestore.current = false
      openedAt.current = window.location.href
      const onKey = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return
        // Capture on window, so an underlying Dialog's Escape doesn't also fire.
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
      }
      window.addEventListener('keydown', onKey, true)
      return () => window.removeEventListener('keydown', onKey, true)
    }
    if (!wasOpen.current) return
    wasOpen.current = false
    if (skipRestore.current) return
    const t = triggerRef.current
    const active = document.activeElement
    const lost = !active || active === document.body
    if (lost && t && t.isConnected && window.location.href === openedAt.current) t.focus()
  }, [open])

  // Let a Dialog opened from one of this menu's items find its way back (#67).
  useLayoutEffect(() => {
    const el = menuRef.current
    const t = triggerRef.current
    if (open && el && t) menuTriggers.set(el, t)
  }, [open])

  /* Keep the popover on screen. It anchors to the trigger (right edge by
     default), so a trigger near the left of a phone pushed a wide menu off
     the left edge (#61). Measure once it is open and slide it back inside
     the viewport. A menu that already fits is not moved, so desktop
     placement is unchanged. `translate` (not `transform`) because the
     menu-in animation owns `transform`. */
  useLayoutEffect(() => {
    const el = menuRef.current
    if (!open || !el) return
    const fit = () => {
      el.style.translate = ''
      const r = el.getBoundingClientRect()
      const vw = document.documentElement.clientWidth
      let dx = 0
      if (r.right > vw - MENU_EDGE) dx = vw - MENU_EDGE - r.right
      if (r.left + dx < MENU_EDGE) dx = MENU_EDGE - r.left
      if (dx !== 0) el.style.translate = `${Math.round(dx)}px 0`
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [open])

  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-block' }}>
      {trigger(open, toggle)}
      {open && (
        <div
          ref={menuRef}
          className="menu"
          style={{ top: 'calc(100% + 6px)', [align]: 0 } as React.CSSProperties}
        >
          {children(close)}
        </div>
      )}
    </div>
  )
}

/* ---------------- Avatar ---------------- */

export function Avatar({
  name,
  size,
  title,
  className,
}: {
  name: string
  size?: 'sm' | 'lg'
  title?: string
  className?: string
}) {
  return (
    <span
      className={cls('avatar', size === 'sm' && 'avatar-sm', size === 'lg' && 'avatar-lg', className)}
      style={{ background: avatarColor(name) }}
      title={title ?? name}
    >
      {initials(name)}
    </span>
  )
}

/* ---------------- Empty state ---------------- */

export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon: ReactNode
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="empty">
      <div className="empty-art">{icon}</div>
      <div className="empty-title">{title}</div>
      {children && <p>{children}</p>}
      {action && <div style={{ marginTop: 6 }}>{action}</div>}
    </div>
  )
}

/* ---------------- Spinner ---------------- */

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="u-row u-muted" style={{ justifyContent: 'center', padding: 40, gap: 10 }}>
      <span className="spinner" aria-hidden />
      {label ?? 'Loading…'}
    </div>
  )
}

/* ---------------- Confirm ---------------- */

export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Delete',
  onConfirm,
  onClose,
}: {
  title: string
  message: string
  confirmLabel?: string
  onConfirm: () => void | Promise<void>
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-danger"
            // aria-disabled, not disabled: a disabled button drops keyboard
            // focus to <body> (#26). The early return keeps it single-shot.
            aria-disabled={busy || undefined}
            onClick={async () => {
              if (busy) return
              setBusy(true)
              await onConfirm()
              onClose()
            }}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <p className="u-muted">{message}</p>
    </Dialog>
  )
}
