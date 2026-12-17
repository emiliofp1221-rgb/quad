import { Link } from 'react-router-dom'
import LegalPage, { type LegalSection } from './LegalPage'
import { LEGAL_DOC_TITLES, LEGAL_TITLES } from '../lib/legal-copy'

/**
 * The privacy notice (#14, narrowed v1). Factual only: every category and
 * provider here is traced to a file in supabase/migrations or api/, and the
 * claims checker reviews each sentence against those files.
 *
 * Rules for editing (CEO decision on #14):
 * - No response-time or turnaround promise, and no SOPIPA, FERPA or DPA position.
 * - #13 (Google sign-in skips the 13+ record) is not live: don't say every account
 *   has a recorded age confirmation until it is.
 * - "Downloading your data" is written from src/lib/exportTables.ts (#68).
 *   EXPORT_TABLES, ACCOUNT_TABLES and OWN_ROWS_EXPORTS are in the download;
 *   every EXPORT_EXCLUDED entry except essay_docs (its text is exported), any
 *   personal table in no list, and uploaded file contents need a "leaves out"
 *   bullet. Update the section whenever any of those lists changes.
 * - CEO amended condition 4 (2026-12-12): name one monitored contact channel, or
 *   say plainly that none exists yet. None does, so the "Your data" section points
 *   to the Settings tools and says there is no other way to ask. Never add an
 *   address, form or placeholder until counsel confirms a channel someone reads.
 */

const UPDATED = '2026-12-17'

const SUMMARY = [
  'There are no ads in Quad, and we don’t sell your data.',
  'Quad makes no AI model calls, so nothing you write trains anything.',
  'If a counselor, parent or other collaborator leaves your workspace, your drafts, comments and plans stay where they are.',
  'You can download a copy of your data from Settings. The download doesn’t yet include everything, and this notice lists what it leaves out.',
  'You can delete your account from Settings. Workspaces you own are deleted with it.',
  'Quad is for people 13 or older.',
]

const SECTIONS: LegalSection[] = [
  {
    id: 'who-we-are',
    heading: 'Who this notice is for',
    body: (
      <>
        <p>
          Quad is a college-application planner for students and the people who help them:
          parents, counselors and others a student invites. This notice explains what Quad
          stores, which services handle it, who can see it, and what you can do about it.
        </p>
        <p>
          It covers everyone who uses Quad: students, parents, counselors, and guests who open an
          essay share link.
        </p>
      </>
    ),
  },
  {
    id: 'what-we-collect',
    heading: 'What Quad stores',
    body: (
      <>
        <p>Quad stores what you and the people in your workspace put into it:</p>
        <ul>
          <li>
            <strong>Your account.</strong> Your name, your email, the role you pick when you set up
            (student, parent, counselor and so on), and your sign-in. If you sign in with Google,
            Google tells Quad your name and email.
          </li>
          <li>
            <strong>Essays.</strong> Essays, their drafts and saved versions, comments and
            suggestions, review requests, and essay share links.
          </li>
          <li>
            <strong>Your academic profile.</strong> The academic profile, courses and grades, and
            test scores you enter.
          </li>
          <li>
            <strong>Activities, recommenders and scholarships.</strong> Your activities list, brag
            sheets, the recommenders you add (their name, how you know them and, if you add it,
            their email), and scholarships you track.
          </li>
          <li>
            <strong>Schools and plans.</strong> Your school list, requirements, deadlines, to-dos
            and decisions.
          </li>
          <li>
            <strong>Cost and aid.</strong> The family finance figures you enter, such as net price,
            application fees, cost of attendance and aid offers.
          </li>
          <li>
            <strong>Messages and notes.</strong> Chat messages in your workspace, and notes on the
            Notes board.
          </li>
          <li>
            <strong>Uploaded files.</strong> Documents you upload to Materials, such as
            transcripts or a résumé.
          </li>
          <li>
            <strong>Notifications.</strong> In-app notifications about activity in your workspace,
            and which kinds you’ve muted.
          </li>
          <li>
            <strong>Activity.</strong> A log of changes in your workspace (who added or changed
            what, and when), and when each person last opened an essay or read the chat. People who
            can see an essay can see when others last opened it.
          </li>
          <li>
            <strong>Your age confirmation.</strong> Quad records that you confirmed you’re 13 or
            older. When you create an account with email and password, the sign-up form asks you.
            When you sign in with Google, Quad asks once after your first sign-in and records when
            you confirmed.
          </li>
          <li>
            <strong>Billing.</strong> If you pay for Quad Plus or a counselor plan, Quad keeps your
            Stripe customer reference and the plan’s status. Stripe holds your card details; Quad
            never sees them. For a counselor plan, Quad records which students each counselor seat
            is linked to. When a counselor invites a new student, Quad keeps the email and label
            the counselor typed, and whether the invite was used.
          </li>
          <li>
            <strong>Guests.</strong> A guest who opens an essay share link signs in with an emailed
            code, so Quad keeps their name and email and the comments they leave.
          </li>
        </ul>
        <p>
          Your browser also keeps your sign-in session and a few display settings (such as which
          workspace you last opened) on your own device. Quad has no advertising or analytics
          trackers.
        </p>
        <p>
          Quad doesn’t track you across other websites, and it doesn’t let other companies do so
          through Quad. Because there’s no tracking to turn off, Quad treats every visit the same
          whether or not your browser sends a Do Not Track signal.
        </p>
      </>
    ),
  },
  {
    id: 'how-we-use-it',
    heading: 'How Quad uses it',
    body: (
      <>
        <p>
          Quad uses what it stores only to run Quad for you: to sign you in, to show your work to
          you and to the people you’ve invited, to send in-app notifications, and to handle
          payment for a paid plan.
        </p>
        <p>
          Quad makes no AI model calls. The suggestions and summaries the app writes are templates
          written by people, chosen by arithmetic on your own data.
        </p>
      </>
    ),
  },
  {
    id: 'who-can-see-it',
    heading: 'Who can see your work',
    body: (
      <>
        <p>
          Each workspace belongs to one student. Only the people the workspace owner invites can
          see it, and each person sees only the sections they’ve been given, at the level they’ve
          been given. Quad’s servers check this every time anyone opens your work.
        </p>
        <p>
          An essay share link lets a guest see that one essay and nothing else. You can turn a
          share link off at any time.
        </p>
        <p>
          If a counselor, parent or other collaborator leaves your workspace, or deletes their own
          account, your drafts, versions, comments and plans stay where they are.
        </p>
      </>
    ),
  },
  {
    id: 'services',
    heading: 'Services that handle your data',
    body: (
      <>
        <p>Quad runs on these services, which handle your data for Quad:</p>
        <ul>
          <li>
            <strong>Supabase</strong> stores Quad’s database and uploaded files, and handles
            sign-in.
          </li>
          <li>
            <strong>Vercel</strong> hosts the Quad website and the server code that handles
            payments.
          </li>
          <li>
            <strong>Stripe</strong> takes payment for Quad Plus and counselor plans.
          </li>
          <li>
            <strong>Google</strong> signs you in, if you choose “Continue with Google”.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'what-we-never-do',
    heading: 'What Quad doesn’t do',
    body: (
      <ul>
        <li>There are no ads in Quad.</li>
        <li>Quad doesn’t sell your data.</li>
        <li>Nothing you write is used to train an AI model. Quad makes no model calls at all.</li>
      </ul>
    ),
  },
  {
    id: 'export',
    heading: 'Downloading your data',
    body: (
      <>
        <p>
          In <strong>Settings</strong>, open <strong>Your data</strong> and choose{' '}
          <strong>Download my data</strong>. You get one file with your profile and the workspaces
          you belong to, including schools, essays and their drafts and versions, essay review
          requests, comments, notes, conversations and their messages, to-dos, deadlines, your
          academic profile, courses and grades, test scores, activities, recommenders, brag sheets,
          scholarships, cost and aid figures, decisions, your workspace’s spelling dictionary and
          notifications.
        </p>
        <p>
          It also includes your notification settings, when you last opened each essay and read
          each conversation, and your own paid plans and your Stripe customer reference.
        </p>
        <p>The download doesn’t include everything yet. Right now it leaves out:</p>
        <ul>
          <li>when other people last opened essays and conversations</li>
          <li>
            your workspace’s plan status and who pays for it, and billing records for plans paid
            for by someone else
          </li>
          <li>a record of billing actions taken on plans</li>
          <li>counselor seat links, and invites counselors have sent to new students</li>
          <li>
            if you signed in with Google, the record of when you confirmed you’re 13 or older
          </li>
          <li>
            the contents of uploaded files, which are listed by name only. You can download each
            file from Materials.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'deleting',
    heading: 'Deleting your account',
    body: (
      <>
        <p>
          In <strong>Settings</strong>, open <strong>Your data</strong> and choose{' '}
          <strong>Delete account</strong>. This deletes your sign-in and your profile. Workspaces
          you own are deleted with it, including every file uploaded to them. Download a copy of
          your data first if you want one.
        </p>
        <p>
          Workspaces you were invited into are left alone: the student keeps their work. Your
          shared comments and messages there stay, without your name on them. Your private
          comments are deleted.
        </p>
      </>
    ),
  },
  {
    id: 'age',
    heading: 'Age',
    body: (
      <p>
        Quad is for people 13 or older. When you create an account with email and password, the
        sign-up form asks you to confirm your age. When you sign in with Google, Quad asks once,
        after your first sign-in and before you can use Quad.
      </p>
    ),
  },
  {
    id: 'your-data',
    heading: 'Your data',
    body: (
      <>
        <p>
          If you have a Quad account, you can download or delete your data yourself. In{' '}
          <Link to="/app/settings" className="inline-link">
            Settings
          </Link>
          , open <strong>Your data</strong>: choose <strong>Download my data</strong> for a copy, or{' '}
          <strong>Delete account</strong> to delete your account. The sections above say what each
          one covers.
        </p>
        <p>There is no other way to make a privacy request yet. Quad has no email address or form for it.</p>
      </>
    ),
  },
  {
    id: 'changes',
    heading: 'Changes to this notice',
    body: (
      <p>
        When this notice changes, the date at the top changes too. The{' '}
        <Link to="/terms" className="inline-link">
          Terms of use
        </Link>{' '}
        explain the rules for using Quad.
      </p>
    ),
  },
]

export default function PrivacyPage() {
  return (
    <LegalPage
      title={LEGAL_TITLES.privacy}
      docTitle={LEGAL_DOC_TITLES.privacy}
      updated={UPDATED}
      summary={SUMMARY}
      sections={SECTIONS}
    />
  )
}
