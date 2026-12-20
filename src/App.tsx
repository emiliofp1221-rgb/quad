import { lazy, Suspense, type ReactNode } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { PLANNER_LINKS } from './lib/deadlines-shape'
import { WorkspaceProvider, useWorkspace } from './lib/workspace-context'
import { ToastProvider, Spinner } from './components/ui'
import AuthPage from './auth/AuthPage'
import AuthCallback from './auth/AuthCallback'
import JoinPage from './auth/JoinPage'
import CounselorJoinPage from './auth/CounselorJoinPage'
import OnboardingPage from './auth/OnboardingPage'
import ClassYearPage from './auth/ClassYearPage'
import { CLASS_YEAR_PATH, needsClassYear } from './auth/class-year-gate'
import AgeConfirmPage from './auth/AgeConfirmPage'
import { RequireAgeConfirmed } from './auth/ageGate'
import AppShell from './app/AppShell'
import DashboardRouter from './app/dash'
import StudentsPage from './app/students/StudentsPage'
import StudentDetailPage from './app/students/StudentDetailPage'
import StudentEssayRedirect from './app/students/StudentEssayRedirect'
import StudentChatRedirect from './app/students/StudentChatRedirect'
import StudentDecisionsRedirect from './app/students/StudentDecisionsRedirect'
import StudentPlannerRedirect from './app/students/StudentPlannerRedirect'
import SchoolsPage from './app/schools/SchoolsPage'
import SchoolDetailPage from './app/schools/SchoolDetailPage'
import EssaysPage from './app/essays/EssaysPage'
import NotesPage from './app/notes/NotesPage'
import ProfilePage from './app/ProfilePage'
import MaterialsPage from './app/MaterialsPage'
import AidPage from './app/AidPage'
import DecisionsPage from './app/DecisionsPage'
import PeoplePage from './app/PeoplePage'
import ChatPage from './app/ChatPage'
import SettingsPage from './app/SettingsPage'

// The marketing site is three tabbed pages under a shared layout.
const MarketingLayout = lazy(() => import('./marketing/MarketingLayout'))
const StudentsMarketing = lazy(() => import('./marketing/StudentsMarketing'))
const CounselorsMarketing = lazy(() => import('./marketing/CounselorsMarketing'))
const PricingMarketing = lazy(() => import('./marketing/PricingMarketing'))
// The privacy notice and terms of use (#14): public, in the marketing chrome.
const PrivacyPage = lazy(() => import('./marketing/PrivacyPage'))
const TermsPage = lazy(() => import('./marketing/TermsPage'))
// The editor pulls in TipTap + Yjs (~170 KB gz) — keep it out of the initial bundle.
const EssayEditorPage = lazy(() => import('./app/essays/EssayEditorPage'))
// The activity/honor drafting hub (two boxes → the editor).
const ActivityWritingPage = lazy(() => import('./app/essays/ActivityWritingPage'))
// The UC Personal Insight Questions hub (eight prompts → the editor).
const UCPiqPage = lazy(() => import('./app/essays/UCPiqPage'))
// Public share-link surface; reuses the editor chunk's workbench.
const GuestEssayPage = lazy(() => import('./app/guest/GuestEssayPage'))
// The brag-sheet fill page pulls in jsPDF on submit — keep it out of the
// initial bundle.
const BragSheetPage = lazy(() => import('./app/BragSheetPage'))
// Planner hosts Calendar and Tasks; lazy so the month grid isn't in the
// initial bundle for a student who lives on Today and Essays.
const PlannerPage = lazy(() => import('./app/PlannerPage'))

function FullSpinner() {
  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}>
      <Spinner />
    </div>
  )
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { authReady, session } = useWorkspace()
  const location = useLocation()
  if (!authReady) return <FullSpinner />
  if (!session) {
    const next = encodeURIComponent(location.pathname + location.search)
    return <Navigate to={`/login?next=${next}`} replace />
  }
  return <>{children}</>
}

/* The caseload layer's route guard.

   `/app/students` was hidden by the nav and by nothing else — no route check,
   no component check, and an RPC that only asked whether you were signed in. A
   read-only Observer typed the URL, minted a real counselor invite and revoked
   it: two writes from the one role whose entire definition is that it cannot
   write anywhere. The migration 000050 gate is what actually holds; this stops
   the page from rendering triage about students to somebody it was never meant
   for, and stops it offering to spend $3/student on their behalf.

   `/app/students/:wsId` is deliberately NOT guarded — the drill-in is scoped to
   one workspace, it verifies membership itself, and a parent reaches it from
   their own dashboard. */
function RequireCaseload({ children }: { children: ReactNode }) {
  const { hasCaseload, membershipsReady } = useWorkspace()
  if (!membershipsReady) return <FullSpinner />
  if (!hasCaseload) return <Navigate to="/app" replace />
  return <>{children}</>
}

function WorkspaceGate({ children }: { children: ReactNode }) {
  const { profile, memberships, membershipsReady } = useWorkspace()
  if (!profile || !membershipsReady) return <FullSpinner />
  if (!profile.onboarded && memberships.length === 0) {
    return <Navigate to="/onboarding" replace />
  }
  if (memberships.length === 0) {
    return <Navigate to="/onboarding" replace />
  }
  // Joined from a counselor invite and never answered the grade question (#170):
  // ask it before Today, on every visit until it is answered.
  if (needsClassYear(profile, memberships)) {
    return <Navigate to={CLASS_YEAR_PATH} replace />
  }
  return <>{children}</>
}

export default function App() {
  return (
    <ToastProvider>
      <WorkspaceProvider>
        <Suspense fallback={<FullSpinner />}>
          <Routes>
            <Route element={<MarketingLayout />}>
              <Route path="/" element={<StudentsMarketing />} />
              <Route path="/for-counselors" element={<CounselorsMarketing />} />
              <Route path="/pricing" element={<PricingMarketing />} />
              <Route path="/privacy" element={<PrivacyPage />} />
              <Route path="/terms" element={<TermsPage />} />
            </Route>
            <Route path="/login" element={<AuthPage mode="login" />} />
            <Route path="/signup" element={<AuthPage mode="signup" />} />
            <Route path="/auth/callback" element={<AuthCallback />} />
            <Route path="/join/:token" element={<JoinPage />} />
            <Route path="/counselor-invite/:token" element={<CounselorJoinPage />} />
            <Route path="/essay/:token" element={<GuestEssayPage />} />
            {/* Not behind RequireAuth: after "No" it must still explain, signed out (#13). */}
            <Route path="/confirm-age" element={<AgeConfirmPage />} />
            <Route
              path="/onboarding"
              element={
                <RequireAuth>
                  <RequireAgeConfirmed>
                    <OnboardingPage />
                  </RequireAgeConfirmed>
                </RequireAuth>
              }
            />
            {/* Not inside WorkspaceGate: the gate sends people here (#170). */}
            <Route
              path={CLASS_YEAR_PATH}
              element={
                <RequireAuth>
                  <RequireAgeConfirmed>
                    <ClassYearPage />
                  </RequireAgeConfirmed>
                </RequireAuth>
              }
            />
            <Route
              path="/app"
              element={
                <RequireAuth>
                  <RequireAgeConfirmed>
                    <WorkspaceGate>
                      <AppShell />
                    </WorkspaceGate>
                  </RequireAgeConfirmed>
                </RequireAuth>
              }
            >
              <Route index element={<DashboardRouter />} />
              {/* The caseload layer: many students, then one. */}
              <Route
                path="students"
                element={
                  <RequireCaseload>
                    <StudentsPage />
                  </RequireCaseload>
                }
              />
              <Route path="students/:wsId" element={<StudentDetailPage />} />
              {/* Deep link from a review queue — adopts the workspace, then
                  hands off to the ordinary single-workspace editor. */}
              <Route path="students/:wsId/essay/:essayId" element={<StudentEssayRedirect />} />
              {/* "Message {Name}" links (#91): adopts the workspace, then Messages. */}
              <Route path="students/:wsId/chat" element={<StudentChatRedirect />} />
              {/* The student file's decisions line (#121): adopts the workspace, then Decisions. */}
              <Route path="students/:wsId/decisions" element={<StudentDecisionsRedirect />} />
              {/* Today's "Planner · N tasks on you" row (#152): adopts the workspace holding the tasks, then To-dos. */}
              <Route path="students/:wsId/planner" element={<StudentPlannerRedirect />} />
              <Route path="schools" element={<SchoolsPage />} />
              <Route path="schools/:id" element={<SchoolDetailPage />} />
              {/* Planner is the nav destination. calendar and tasks keep
                  resolving because stored notification links point at them
                  (see RETIRED.md), but only as redirects into the matching
                  Planner view, replacing the history entry (#27). */}
              <Route path="planner" element={<PlannerPage />} />
              <Route path="calendar" element={<Navigate to={PLANNER_LINKS.month} replace />} />
              <Route path="tasks" element={<Navigate to={PLANNER_LINKS.todos} replace />} />
              <Route path="essays" element={<EssaysPage />} />
              <Route path="essays/activity/:entryId" element={<ActivityWritingPage />} />
              {/* Static segments outrank dynamic ones in React Router v6, so
                  `essays/uc` wins over `essays/:id` whatever the order. */}
              <Route path="essays/uc" element={<UCPiqPage />} />
              <Route path="essays/:id" element={<EssayEditorPage />} />
              <Route path="notes" element={<NotesPage />} />
              <Route path="profile" element={<ProfilePage />} />
              <Route path="materials" element={<MaterialsPage />} />
              <Route path="brag-sheets/:id" element={<BragSheetPage />} />
              <Route path="aid" element={<AidPage />} />
              <Route path="decisions" element={<DecisionsPage />} />
              <Route path="people" element={<PeoplePage />} />
              <Route path="chat" element={<ChatPage />} />
              <Route path="settings" element={<SettingsPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </WorkspaceProvider>
    </ToastProvider>
  )
}
