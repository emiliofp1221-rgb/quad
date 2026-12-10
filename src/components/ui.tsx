import {
  createContext,
  useCallback,
  useContext,
  useEffect,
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

/* ---------------- Dialog ---------------- */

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
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return createPortal(
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="dialog"
        role="dialog"
        aria-modal="true"
        style={wide ? { maxWidth: 640 } : undefined}
      >
        <div className="dialog-head">
          <div className="dialog-title">{title}</div>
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

export function Menu({
  trigger,
  children,
  align = 'right',
}: {
  trigger: (open: boolean, toggle: () => void) => ReactNode
  children: (close: () => void) => ReactNode
  align?: 'left' | 'right'
}) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const ref = useClickOutside(close)

  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-block' }}>
      {trigger(open, () => setOpen((o) => !o))}
      {open && (
        <div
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
            disabled={busy}
            onClick={async () => {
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
