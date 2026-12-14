import { Link } from 'react-router-dom'
import LegalPage, { type LegalSection } from './LegalPage'
import { LEGAL_DOC_TITLES, LEGAL_TITLES } from '../lib/legal-copy'

/**
 * The terms of use (#14, narrowed v1). Same rules as PrivacyPage.tsx: factual,
 * no response-time promise, no SOPIPA, FERPA or DPA position, and no contact
 * channel until counsel confirms one that is monitored.
 */

const UPDATED = '2026-12-12'

const SUMMARY = [
  'Quad is for people 13 or older.',
  'Your work belongs to you. Each workspace belongs to its student.',
  'Only share your workspace and your share links with people you trust, and keep your sign-in to yourself.',
  'Quad’s school data is for information only. It is never a promise about admission, cost or aid.',
  'You can delete your account from Settings whenever you like.',
]

const SECTIONS: LegalSection[] = [
  {
    id: 'who-can-use-quad',
    heading: 'Who can use Quad',
    body: (
      <p>
        Quad is for people 13 or older. By creating an account you confirm you are. These terms
        and the{' '}
        <Link to="/privacy" className="inline-link">
          Privacy notice
        </Link>{' '}
        apply to everyone who uses Quad, including guests who open an essay share link.
      </p>
    ),
  },
  {
    id: 'your-account',
    heading: 'Your account',
    body: (
      <p>
        Keep your password to yourself, and don’t let anyone else use your account. You’re
        responsible for what happens in your account.
      </p>
    ),
  },
  {
    id: 'your-work',
    heading: 'Your work stays yours',
    body: (
      <>
        <p>
          What you write and upload stays yours. Quad stores it and shows it to the people you
          give access to, only so that Quad can work for you.
        </p>
        <p>
          Each workspace belongs to its student. If a counselor, parent or other collaborator
          leaves the workspace or deletes their account, the student keeps every draft, version,
          comment and plan.
        </p>
      </>
    ),
  },
  {
    id: 'sharing',
    heading: 'Sharing and guests',
    body: (
      <>
        <p>
          The workspace owner decides who joins and what each person can see and do. Invite only
          people you trust, and remove anyone who shouldn’t be there any more.
        </p>
        <p>
          A share link lets a guest see and comment on one essay. Send it only to the people you
          mean it for. You can turn a share link off at any time.
        </p>
      </>
    ),
  },
  {
    id: 'plans-and-billing',
    heading: 'Quad Plus, counselor plans and billing',
    body: (
      <p>
        The{' '}
        <Link to="/pricing" className="inline-link">
          Pricing
        </Link>{' '}
        page shows what each plan includes and what it costs. If you pay for Quad Plus or a
        counselor plan, Stripe takes the payment, and Stripe’s own terms apply to it.
      </p>
    ),
  },
  {
    id: 'using-quad-fairly',
    heading: 'Using Quad fairly',
    body: (
      <>
        <p>When you use Quad, don’t:</p>
        <ul>
          <li>try to see a workspace, essay or file you haven’t been given</li>
          <li>upload anything you don’t have the right to share</li>
          <li>harass, threaten or deceive the people you work with</li>
          <li>try to break, overload or get around how Quad works</li>
        </ul>
      </>
    ),
  },
  {
    id: 'school-data',
    heading: 'School data is for information only',
    body: (
      <p>
        Quad’s school facts come from IPEDS, the College Scorecard and each school’s Common Data
        Set. They can be out of date or missing. Check what matters with the school itself.
        Nothing in Quad is a promise about admission, cost or aid.
      </p>
    ),
  },
  {
    id: 'ending',
    heading: 'Ending your account',
    body: (
      <p>
        You can delete your account from Settings, under Your data. The{' '}
        <Link to="/privacy#deleting" className="inline-link">
          Privacy notice
        </Link>{' '}
        explains what is deleted and what stays.
      </p>
    ),
  },
  {
    id: 'changes',
    heading: 'Changes to these terms',
    body: <p>When these terms change, the date at the top changes too.</p>,
  },
]

export default function TermsPage() {
  return (
    <LegalPage
      title={LEGAL_TITLES.terms}
      docTitle={LEGAL_DOC_TITLES.terms}
      updated={UPDATED}
      summary={SUMMARY}
      sections={SECTIONS}
    />
  )
}
