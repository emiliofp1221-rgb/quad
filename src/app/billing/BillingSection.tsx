import { useEffect, useState } from 'react'
import { Check, CreditCard, Sparkles, Users } from 'lucide-react'
import { useWorkspace, useTableVersion } from '../../lib/workspace-context'
import {
  billableSeats,
  BILLING_LIVE,
  COUNSELOR_FREE,
  counselorLaunchMonthly,
  counselorMonthly,
  getCounselorSubscription,
  listCounselorSeats,
  openPortal,
  PRICING,
  removeStudentFromPlan,
  startCheckout,
  STUDENT_PLUS_FREE,
  syncSubscription,
} from '../../lib/billing'
import { useToast } from '../../components/ui'
import { cls } from '../../lib/utils'
import type { BillingSubscription, CounselorSeat } from '../../lib/types'
import { AddStudentDialog } from './AddStudentDialog'

/* The Billing tab. Shows a student's Plus status for the workspace they own and,
   if they advise anyone, their counselor plan. During beta nothing is charged —
   every price carries a "free in beta" note and the actions grant/track without
   touching Stripe. */
export default function BillingSection() {
  const { isOwner, memberships } = useWorkspace()
  const isCounselor = memberships.some((m) => m.role === 'advisor')

  return (
    <>
      {!BILLING_LIVE && (
        <div className="card card-pad set-section bill-beta">
          <div className="title-icon">
            <Sparkles size={16} aria-hidden />
            <strong>Everything is free while Quad is in beta.</strong>
          </div>
          <p className="u-sm u-muted">
            The prices below are what they'll be at launch. You won't be charged before then —
            adding a student or turning on Plus works today at no cost.
          </p>
        </div>
      )}

      {isOwner && <StudentPlusCard />}
      {isCounselor && <CounselorPlanCard />}
      {!isOwner && !isCounselor && (
        <div className="card card-pad set-section">
          <div className="card-title">Billing</div>
          <p className="u-sm u-muted">
            Nothing to bill on this account — Quad Plus is managed by the student who owns the
            workspace, or by their counselor.
          </p>
        </div>
      )}
    </>
  )
}

/* ---------------- Student: Quad Plus for the workspace they own ---------------- */

function StudentPlusCard() {
  const { workspace, wsId, plan, plusSource } = useWorkspace()
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)

  async function upgrade(planKey: 'plus_monthly' | 'plus_annual') {
    if (!wsId) return
    setBusy(planKey)
    try {
      const live = await startCheckout(planKey, wsId)
      if (!live) toast('Free while in beta — you already have everything Plus offers.')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not start checkout')
    } finally {
      setBusy(null)
    }
  }

  async function manage() {
    setBusy('portal')
    try {
      const live = await openPortal()
      if (!live) toast('Billing is free during beta — nothing to manage yet.')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not open billing')
    } finally {
      setBusy(null)
    }
  }

  const coveredByCounselor = plan === 'plus' && plusSource === 'counselor'
  const selfPlus = plan === 'plus' && plusSource === 'student_self'

  return (
    <div className="card card-pad set-section">
      <div className="card-title">Your plan{workspace ? ` · ${workspace.name}` : ''}</div>

      {coveredByCounselor ? (
        <div className="set-impact">
          <div className="set-impact-head title-icon">
            <Sparkles size={16} aria-hidden /> Quad Plus — covered by your counselor
          </div>
          <p className="u-sm u-muted">
            Your counselor provides Quad Plus for your workspace. You don't pay anything.
          </p>
        </div>
      ) : STUDENT_PLUS_FREE ? (
        <div className="set-impact">
          <div className="set-impact-head title-icon">
            <Sparkles size={16} aria-hidden /> Quad Plus — included free
          </div>
          <p className="u-sm u-muted">
            Every student gets Quad Plus free right now — unlimited collaborators and
            per-person roles, at no cost.
          </p>
        </div>
      ) : selfPlus ? (
        <>
          <p className="u-sm u-muted">
            You're on <strong>Quad Plus</strong>. Thanks for supporting Quad.
          </p>
          <div className="u-row" style={{ marginTop: 12 }}>
            <button className="btn btn-secondary" onClick={manage} disabled={busy === 'portal'}>
              <CreditCard size={15} aria-hidden /> Manage billing
            </button>
          </div>
        </>
      ) : (
        <>
          {/* Not "free forever", and not "upgrade for unlimited collaborators"
              — entitlement gating is plumbing-only, nothing is locked, and
              inventing a limit in order to sell its removal is the one thing
              this product's own pricing page promises not to do. */}
          <p className="u-sm u-muted">
            You're on <strong>Quad</strong>, free during the beta — nothing is locked and
            everyone you invite has full access. <strong>Quad Plus</strong> is what this
            becomes when the beta ends.
          </p>
          <div className="bill-plan-grid">
            <div className="bill-plan">
              <div className="bill-plan-price">
                <span className="display">${PRICING.studentPlusMonthly}</span>
                <span className="u-xs u-muted">/ month</span>
              </div>
              <button className="btn btn-primary" onClick={() => upgrade('plus_monthly')} disabled={busy === 'plus_monthly'}>
                {busy === 'plus_monthly' ? '…' : 'Go Plus monthly'}
              </button>
            </div>
            <div className="bill-plan">
              <div className="bill-plan-price">
                <span className="display">${PRICING.studentPlusAnnual}</span>
                <span className="u-xs u-muted">/ application year</span>
              </div>
              <button className="btn btn-secondary" onClick={() => upgrade('plus_annual')} disabled={busy === 'plus_annual'}>
                {busy === 'plus_annual' ? '…' : 'Go Plus for the year'}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

/* ---------------- Counselor: base + per-student seats ---------------- */

function CounselorPlanCard() {
  const { session } = useWorkspace()
  const seatsVersion = useTableVersion('counselor_seats', 'workspace_entitlements')
  const myId = session?.user.id ?? ''
  const toast = useToast()
  const [seats, setSeats] = useState<CounselorSeat[]>([])
  const [sub, setSub] = useState<BillingSubscription | null>(null)
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  async function refresh() {
    if (!myId) return
    // Just back from Stripe Checkout? Pull the fresh subscription before reading.
    if (BILLING_LIVE && new URLSearchParams(window.location.search).get('billing') === 'success') {
      await syncSubscription()
    }
    const [s, sb] = await Promise.all([listCounselorSeats(myId), getCounselorSubscription(myId)])
    setSeats(s)
    setSub(sb)
  }
  useEffect(() => {
    refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myId, seatsVersion])

  async function remove(wsId: string) {
    setBusy(wsId)
    try {
      await removeStudentFromPlan(wsId)
      await refresh()
      toast('Student removed from your plan')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not remove the student')
    } finally {
      setBusy(null)
    }
  }

  async function manage() {
    setBusy('portal')
    try {
      const live = await openPortal()
      if (!live) toast('Billing is free during beta — nothing to manage yet.')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not open billing')
    } finally {
      setBusy(null)
    }
  }

  async function subscribe() {
    setBusy('subscribe')
    try {
      const live = await startCheckout('counselor')
      if (!live) toast('Free while in beta — nothing to pay yet.')
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not start checkout')
    } finally {
      setBusy(null)
    }
  }

  const count = seats.length
  const billable = billableSeats(count)
  const launchMonthly = counselorLaunchMonthly(count)
  const monthly = counselorMonthly(count)
  // Free through the 2026–27 season. Only prompt to subscribe once counselors
  // are paid AND billing is live AND they haven't started yet.
  const needsSubscribe = BILLING_LIVE && !COUNSELOR_FREE && count > 0 && !sub

  return (
    <div className="card card-pad set-section">
      <div className="card-title title-icon">
        <Users size={16} aria-hidden /> Your counselor plan
      </div>

      <div className="bill-counselor-total">
        <div>
          <span className="display bill-total-num">${monthly.toFixed(0)}</span>
          <span className="u-xs u-muted">
            {' '}/ month{COUNSELOR_FREE ? ' · free through the 2026–27 season' : ''}
          </span>
        </div>
        <p className="u-xs u-muted">
          {count} student{count === 1 ? '' : 's'}
          {COUNSELOR_FREE
            ? ` · at launch: $${PRICING.counselorBase} base + ${billable} × $${PRICING.counselorSeat}/mo = $${launchMonthly}/mo`
            : ` · $${PRICING.counselorBase} base + ${billable} × $${PRICING.counselorSeat}/mo`}
        </p>
      </div>

      {needsSubscribe && (
        <p className="u-sm" style={{ marginTop: 8, color: 'var(--accent)' }}>
          Your free window has closed — subscribe (${launchMonthly}/mo) to keep your{' '}
          {count} student{count === 1 ? '' : 's'} covered.
        </p>
      )}

      <div className="u-row" style={{ marginTop: 12, gap: 8 }}>
        <button className={cls('btn', needsSubscribe ? 'btn-secondary' : 'btn-primary')} onClick={() => setAdding(true)}>
          <Users size={15} aria-hidden /> Add a student
        </button>
        {needsSubscribe ? (
          <button className="btn btn-accent" onClick={subscribe} disabled={busy === 'subscribe'}>
            <CreditCard size={15} aria-hidden /> Subscribe · ${launchMonthly}/mo
          </button>
        ) : (
          <button className="btn btn-secondary" onClick={manage} disabled={busy === 'portal'}>
            <CreditCard size={15} aria-hidden /> Manage billing
          </button>
        )}
      </div>

      {count > 0 && (
        <div style={{ marginTop: 14 }}>
          <div className="field-label" style={{ marginBottom: 6 }}>
            Students on your plan
          </div>
          <ul className="set-impact-list">
            {seats.map((s) => (
              <li key={s.id} className="u-row" style={{ justifyContent: 'space-between' }}>
                <span className="u-sm title-icon">
                  <Check size={14} aria-hidden /> {s.workspace?.name ?? 'Student'}
                </span>
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={busy === s.workspace_id}
                  onClick={() => remove(s.workspace_id)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {adding && (
        <AddStudentDialog
          onClose={() => setAdding(false)}
          onChanged={refresh}
        />
      )}
    </div>
  )
}
