import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Check, Wallet } from 'lucide-react'
import { useReveal } from './useReveal'
import {
  COUNSELOR_FREE,
  COUNSELOR_FREE_THROUGH,
  PRICING,
  STUDENT_PLUS_FREE,
  counselorLaunchMonthly,
  counselorMonthly,
  money,
} from '../lib/billing-prices'

/**
 * Pricing — rebuilt on the `ed-*` edition shell (2026-07-31).
 *
 * THE OLD PAGE SOLD TIERS THAT DO NOT EXIST. It rendered two student plan cards
 * — "Quad" and "Quad Plus" — with a "Most popular" flag, a monthly/annual
 * toggle, and a perk list in which Plus bought you "Unlimited collaborators",
 * "Both parents, counselors & teachers together" and "Per-person roles &
 * permissions". None of that is a Plus feature: entitlement gating is
 * plumbing-only (`src/lib/entitlements.ts` gates nothing yet), every account
 * gets every module, and STUDENT_PLUS_FREE has been true the whole time. A
 * previous pass caught the same class of claim on that same card — "invite one
 * person" sold as a tier limit — fixed the one line, and left the rest of the
 * grid standing.
 *
 * So the grid is gone. The page now states what is charged to whom, which today
 * is nothing to anybody, and shows the launch prices as what they are: numbers
 * on paper that nobody is paying yet.
 *
 * EVERY FIGURE COMES FROM `lib/billing-prices.ts`. The old page hardcoded "$10",
 * "$3", "$9.99" and "$59" across nine places including its own estimator
 * arithmetic (`${10 + 3 * students}`), so a price change had to be found by
 * grep. The flags are read too, not assumed: if COUNSELOR_FREE is ever flipped,
 * this page stops saying counselors are free.
 */

/** What every account gets. NOT a tier list — there are no tiers. Each line is
 *  a module that exists in the app today; nothing here is gated on anything. */
const INCLUDED = [
  'A school list with rounds, requirements and a fit read',
  'A catalogue of 1,900+ U.S. colleges',
  'Essays with parallel versions, margin comments and suggestions',
  'The UC track — four Personal Insight Questions, answered once',
  'A planner that unifies rounds, requirements, to-dos and events',
  'Profile, test scores and a per-grade transcript',
  'Activities and honors, with drafting for each entry',
  'Aid, costs, fee waivers and scholarship tracking',
  'Brag sheets and recommenders, submitted as a PDF',
  'A shared whiteboard of notes and clusters',
  'Team chat and direct messages',
  'As many collaborators as you want, at four access levels',
]

export default function PricingMarketing() {
  const [students, setStudents] = useState(10)
  useReveal()

  const today = useMemo(
    () =>
      new Date().toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
      }),
    [],
  )

  // Two figures, both from the billing layer: what the caseload costs at launch,
  // and what it costs today — which `counselorMonthly()` returns as 0 while
  // COUNSELOR_FREE holds. Reading the flag rather than hardcoding "$0" means
  // this page stops claiming counselors are free the moment they aren't.
  const launch = counselorLaunchMonthly(students)
  const today_ = counselorMonthly(students)

  return (
    <div className="ed">
      {/* ---------------- masthead ---------------- */}
      <section className="ed-hero">
        <div className="ed-wrap">
          <p className="ed-masthead">
            <span>{today}</span>
            <span className="ed-masthead-r">An edition on price</span>
          </p>
          <h1 className="ed-headline display">
            Right now,
            <br />
            <em>nobody pays.</em>
          </h1>
          <p className="ed-deck">
            Quad is in beta and nothing is being charged to anyone — not to students, not to
            families, not to counselors. Below is what it will cost when that changes, who it
            will be charged to, and who it will never be charged to.
          </p>
          <div className="ed-cta">
            <Link to="/signup" className="btn btn-accent btn-lg">
              Start your Quad <ArrowRight />
            </Link>
            <a href="#counselors" className="ed-jump">
              Skip to counselor pricing
            </a>
          </div>
          <p className="ed-fine">
            No card to enter · nothing to cancel · 13+
          </p>
        </div>
      </section>

      {/* ---------------- the state of play ---------------- */}
      <section className="ed-sec reveal" id="state">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>Where things stand</span>
            <span>Today</span>
          </div>
          <h2 className="ed-h2 display">One number, and it is zero.</h2>
          <div className="ed-state">
            <p>
              <strong>Every plan is free while Quad is in beta.</strong> There is no card
              field anywhere in the product and no subscription to cancel. The prices further
              down are what they will be at launch — you will not be charged before then, and
              we will say so well in advance rather than letting a first invoice be the
              announcement.
            </p>
          </div>
        </div>
      </section>

      {/* ---------------- students ---------------- */}
      <section className="ed-sec reveal" id="students">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>For students</span>
            <span>{STUDENT_PLUS_FREE ? 'Free' : money(PRICING.studentPlusMonthly)}</span>
          </div>
          <h2 className="ed-h2 display">Students don’t pay to apply.</h2>
          <p className="ed-lede">
            Not a limited tier, not a trial, not a version with the good parts removed — the
            whole product. There is no student plan to choose between, because there is only
            one and everybody is on it.
          </p>

          <div className="pm-model">
            <span className="pm-fig">
              <span className="n">$0</span>
              <span className="u">for every student</span>
            </span>
            {!STUDENT_PLUS_FREE && (
              <>
                <span className="pm-op" aria-hidden>
                  ·
                </span>
                <span className="pm-fig pm-later">
                  <span className="n">{money(PRICING.studentPlusMonthly)}</span>
                  <span className="u">/ month</span>
                </span>
              </>
            )}
          </div>

          <div className="ed-state">
            <p>
              A self-pay price for Quad Plus exists on paper —{' '}
              {money(PRICING.studentPlusMonthly)} a month, or{' '}
              {money(PRICING.studentPlusAnnual)} for a whole application year — and it is{' '}
              <strong>not being charged to anyone</strong>. Quad Plus is free for every
              student for now. If a counselor adds you to their plan it stays free, on them,
              and it never lands on you or your family.
            </p>
          </div>
        </div>
      </section>

      {/* ---------------- counselors ---------------- */}
      <section className="ed-sec reveal" id="counselors">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>For counselors</span>
            <span>{COUNSELOR_FREE ? `Free through ${COUNSELOR_FREE_THROUGH}` : 'At launch'}</span>
          </div>
          <h2 className="ed-h2 display">
            A flat base, plus a few dollars a student. No tiers.
          </h2>
          <p className="ed-lede">
            Counselors are free at least through the {COUNSELOR_FREE_THROUGH} application
            season. After that the model is one base fee plus a per-student fee, billed
            monthly — every student, with no free-seat allowance to age out of and no plan to
            get bumped up a rung of.
          </p>

          <div className="pm-model">
            <span className="pm-fig">
              <span className="n">{money(PRICING.counselorBase)}</span>
              <span className="u">/ month base</span>
            </span>
            <span className="pm-op" aria-hidden>
              +
            </span>
            <span className="pm-fig">
              <span className="n">{money(PRICING.counselorSeat)}</span>
              <span className="u">/ month per student</span>
            </span>
          </div>

          <div className="pm-est">
            <label htmlFor="pm-students" className="pm-est-label">
              Your caseload: <strong>{students}</strong> student{students === 1 ? '' : 's'}
            </label>
            <input
              id="pm-students"
              type="range"
              min={1}
              max={100}
              value={students}
              onChange={(e) => setStudents(Number(e.target.value))}
              className="pm-range"
            />
            <p className="pm-out">
              <span className={COUNSELOR_FREE ? 'n now' : 'n'}>{money(today_)}</span>
              <span className="u">a month today</span>
            </p>
            <p className="pm-out-note">
              {COUNSELOR_FREE && <>{money(launch)} a month at launch. </>}
              {students === 1
                ? 'That student gets'
                : `All ${students} of them get`}{' '}
              Quad Plus, on you — never on them.
            </p>
          </div>

          <p className="ed-aside">
            That is the whole calculation. No per-seat minimum, no annual commitment, no
            enterprise tier with the useful features behind it, and no student anywhere in it
            paying a cent.
          </p>

          <div className="ed-cta">
            <Link to="/signup" className="btn btn-accent btn-lg">
              Start with your students <ArrowRight />
            </Link>
            <Link to="/for-counselors" className="ed-jump">
              See what a counselor opens
            </Link>
          </div>
        </div>
      </section>

      {/* ---------------- what's included ---------------- */}
      <section className="ed-sec reveal" id="included">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>What you get</span>
            <span>All of it</span>
          </div>
          <h2 className="ed-h2 display">There is no comparison table, because there is nothing to compare.</h2>
          <p className="ed-lede">
            Every account gets every part of Quad. Nothing on this list is held back for a
            higher plan, and nothing is metered.
          </p>
          <ul className="pm-inc">
            {INCLUDED.map((line) => (
              <li key={line}>
                <Check /> {line}
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* ---------------- schools & districts ---------------- */}
      <section className="ed-sec reveal" id="districts">
        <div className="ed-wrap">
          <div className="ed-panel">
            <span className="ed-panel-icon">
              <Wallet />
            </span>
            <div>
              <h2 className="ed-h2 display">Thinking bigger than one caseload?</h2>
              <p>
                Quad today is built for a counselor and their students. There is no district
                plan, no SSO and no roster sync — you invite each student with a link, and
                accepting it connects their workspace to your caseload. If you need a
                district-level rollout, we are not there yet, and we would rather tell you
                that than sell it to you and work it out afterwards. Every counselor on your
                team is free at least through the {COUNSELOR_FREE_THROUGH} application season
                in the meantime.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- FAQ ---------------- */}
      <section className="ed-sec reveal" id="pricing-faq">
        <div className="ed-wrap">
          <div className="rule-head">
            <span>Fair questions</span>
            <span>About money</span>
          </div>
          <h2 className="ed-h2 display">Ask the awkward ones.</h2>
          <div className="ed-faq">
            <div className="ed-faq-item">
              <h3>Is it really free right now?</h3>
              <p>
                Yes, for everyone. Billing is built but dormant — there is no card field in
                the product and no charge is being made to any account, student or counselor.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>Will students ever be charged?</h3>
              <p>
                A self-pay price for Quad Plus exists in the code and is switched off. If it
                is ever switched on we will say so plainly and in advance. What will not
                change is the counselor path: a student on a counselor’s plan is covered by
                that counselor, never billed directly.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>What happens if I add a student mid-month?</h3>
              <p>
                Nothing today — counselors are free. At launch the seat is added to your
                monthly bill from that point, and removing a student removes the seat. The
                ledger of who is on your plan is kept in Quad itself, so the count is
                something you can see rather than infer from an invoice.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>Is there a free trial, or a limit I will hit?</h3>
              <p>
                Neither. There is no trial because there is nothing to trial past — everyone
                has the whole product — and no cap on schools, essays, versions,
                collaborators or anything else you can accumulate.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>Do you sell data, or run ads?</h3>
              <p>
                No, and there is nothing to sell to a model either: Quad makes no model calls
                at all, so no essay of yours trains anything. Workspaces are isolated from one
                another and every read is checked in the database rather than merely hidden in
                the interface.
              </p>
            </div>
            <div className="ed-faq-item">
              <h3>What happens to my work if I stop paying — or stop using Quad?</h3>
              <p>
                The workspace belongs to the student. A counselor leaving, a plan ending or a
                collaborator deleting their account won’t remove the student’s drafts, versions,
                comments or plans. If you’re the student and you delete your own account, your
                workspace and everything in it are deleted too. Download a copy of your data from
                Settings first.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- closer ---------------- */}
      <section className="ed-final reveal">
        <div className="ed-wrap">
          <p className="ed-masthead">
            <span>Today</span>
          </p>
          <h2 className="ed-headline display">
            Start now, pay <em>nothing.</em>
          </h2>
          <p className="ed-deck">
            Setting up takes about two minutes, and there is no card to enter at the end of
            it. If you are a counselor, your first student invite is the same two minutes.
          </p>
          <div className="ed-cta">
            <Link to="/signup" className="btn btn-accent btn-lg">
              Start your Quad <ArrowRight />
            </Link>
            <Link to="/login" className="ed-jump">
              I already have one
            </Link>
          </div>
        </div>
      </section>
    </div>
  )
}
