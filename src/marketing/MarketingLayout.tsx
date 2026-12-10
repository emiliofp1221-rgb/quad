import { useEffect } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import { QuadMark } from '../components/QuadMark'
import './marketing.css'

/**
 * Shared chrome for the three marketing tabs — For students (/), For counselors
 * (/for-counselors), and Pricing (/pricing). The nav's segmented control is the
 * primary navigation now that the old one-page scroll became three routes; it
 * stays visible on mobile because there's nowhere else to go.
 */

const TABS = [
  { to: '/', label: 'For students', end: true },
  { to: '/for-counselors', label: 'For counselors', end: false },
  { to: '/pricing', label: 'Pricing', end: false },
]

export default function MarketingLayout() {
  const { pathname } = useLocation()

  // Each tab is its own page; land at the top when switching between them.
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])

  return (
    <div className="mk">
      <header className="mk-nav">
        <Link to="/" className="mk-word">
          <QuadMark size={26} />
          Quad
        </Link>
        <nav className="mk-tabs" aria-label="Audience">
          {TABS.map((t) => (
            <NavLink
              key={t.to}
              to={t.to}
              end={t.end}
              className={({ isActive }) => (isActive ? 'on' : '')}
            >
              {t.label}
            </NavLink>
          ))}
        </nav>
        <div className="u-row mk-nav-cta">
          <Link to="/login" className="btn btn-ghost">
            Sign in
          </Link>
          <Link to="/signup" className="btn btn-primary">
            Start your Quad
          </Link>
        </div>
      </header>

      <Outlet />

      <footer className="mk-foot">
        <span className="u-row" style={{ gap: 8 }}>
          <QuadMark size={20} /> Quad
        </span>
        <nav className="mk-foot-links" aria-label="Marketing">
          <Link to="/">For students</Link>
          <Link to="/for-counselors">For counselors</Link>
          <Link to="/pricing">Pricing</Link>
          <Link to="/login">Sign in</Link>
        </nav>
        <p className="u-xs u-faint">
          Built for the class of 2027 and beyond. School data from IPEDS, the College
          Scorecard, and each school's Common Data Set — informational, never a promise.
        </p>
        <p className="u-xs u-faint">v{__APP_VERSION__}</p>
      </footer>
    </div>
  )
}
