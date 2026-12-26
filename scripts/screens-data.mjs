/**
 * The made-up family, counselor and backend that `scripts/screens.mjs` opens Quad's screens on.
 * Everyone here is invented. Names and titles are long on purpose: long text is what breaks a layout.
 * A new table or screen goes here, so that every shift sees it.
 */
const MADE = '2026-09-01T14:00:00Z'
const RECENT = '2026-12-27T17:00:00Z'
/** The clock on every page: the same pictures come out on any day. */
export const NOW = '2026-12-27T20:00:00Z'

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const WS = id(100)
const row = (n, fields) => ({ id: id(n), workspace_id: WS, created_at: MADE, updated_at: MADE, ...fields })

const PEOPLE = {
  student: { id: id(1), role: 'owner', role_hint: 'student', name: 'Alexandria Montgomery-Whitfield', email: 'alexandria@example.test' },
  counselor: { id: id(2), role: 'advisor', role_hint: 'counselor', name: 'Maximiliano Wetherington', email: 'maximiliano@example.test' },
  parent: { id: id(3), role: 'supporter', role_hint: 'parent', name: 'Ellen Whitfield', email: 'ellen@example.test' },
}
const [ME, COUNSELOR, PARENT] = Object.values(PEOPLE).map((p) => p.id)

const SCHOOLS = [
  // name, city, state, category, round date, accepts %, SAT low, SAT high, students, cost, net price
  ['University of North Carolina at Chapel Hill', 'Chapel Hill', 'NC', 'reach', '2027-01-11', 17, 1370, 1530, 20681, 58000, 21000],
  ['Massachusetts Institute of Technology', 'Cambridge', 'MA', 'reach', '2027-01-04', 4, 1520, 1580, 4576, 85960, 11110],
  ['Yale University', 'New Haven', 'CT', 'reach', '2027-01-01', 5, 1480, 1580, 6590, 87150, 18400],
  ['Skidmore College', 'Saratoga Springs', 'NY', 'target', '2027-01-15', 21, 1310, 1450, 2758, 81140, 31000],
  ['University of Vermont', 'Burlington', 'VT', 'target', '2027-03-11', 60, 1230, 1400, 11614, 61000, 27777],
  ['Rice University', 'Houston', 'TX', 'target', '2026-12-31', 8, 1500, 1570, 4494, 74110, 9000],
  ['Ohio State University', 'Columbus', 'OH', 'safety', '2027-02-01', 53, 1260, 1420, 46815, 52000, 14100],
].map(([name, city, state, category, round_date, acceptance_rate, sat_low, sat_high, undergrad_population, cost, net_price], i) =>
  row(200 + i, {
    catalog_id: null, name, city, state, category, position: i, hidden_at: null, round: i % 3 ? 'rd' : 'ea', round_date,
    app_status: 'applying', app_platform: null, notes: '', acceptance_rate, sat_low, sat_high, act_low: 30, act_high: 34,
    undergrad_population, cost, cost_in_state: null, residency: null, cost_basis: 'coa', app_fee: [85, 75, 80, 65, 55, 75, 60][i],
    fee_waived: i === 3, net_price, added_by: ME,
  }))

const ESSAYS = [
  // title, kind, status, school, word limit, words written
  ['The clock shop on Alder Street', 'personal', 'drafting', null, 650, 412],
  ['Describe a community you belong to and your place within it', 'supplement', 'in_review', 0, 250, 231],
  ['Why Yale?', 'supplement', 'not_started', 2, 125, 0],
  ['What do you do simply for the pleasure of it?', 'supplement', 'drafting', 1, 200, 111],
  ['Thomas J. Watson Memorial Scholarship essay', 'scholarship', 'final', null, 1000, 987],
].map(([title, kind, status, school, word_limit, words], i) =>
  row(300 + i, {
    title, prompt: 'Tell us your story.', kind, status, list_school_id: school === null ? null : id(200 + school), word_limit,
    content: Array(words).fill('clock').join(' '), last_edited_by: ME, last_edited_at: RECENT, active_draft_id: id(400 + i),
    on_deck_at: i === 1 ? '2026-12-27T14:00:00Z' : null, due_date: i < 2 ? '2026-12-31' : null,
    activity_entry_id: null, activity_section: null, uc_piq_number: null,
  }))

const note = (i, topic, title, x, y, inCluster) =>
  row(700 + i, {
    author_id: ME, topic, title, body: 'Ask about the 11 am tour and the 1:1 with the studio head.',
    checklist: i === 1 ? [{ id: 'a', text: 'Transcript', done: true }, { id: 'b', text: 'Fee waiver', done: false }] : [],
    color: null, x, y, rotation: 0, z: i, shared: false, link_type: i ? null : 'school', link_id: i ? null : id(202),
    cluster_id: inCluster ? id(790) : null, cluster_x: 40 + (i % 3) * 230, cluster_y: 40,
  })

const profile = (p) => ({ id: p.id, name: p.name, email: p.email, role_hint: p.role_hint, onboarded: true, created_at: MADE })
const WORKSPACE = { id: WS, name: 'Alexandria’s applications', owner_id: ME, grad_year: 2027, home_state: 'NC', created_at: MADE }

const TABLES = {
  profiles: Object.values(PEOPLE).map(profile),
  workspaces: [WORKSPACE],
  workspace_members: Object.values(PEOPLE).map((p) => ({
    workspace_id: WS, user_id: p.id, role: p.role, perms: p.role === 'supporter' ? { finance: 'view', decisions: 'view' } : {},
    title: null, created_at: MADE, profile: profile(p), workspace: WORKSPACE,
  })),
  list_schools: SCHOOLS,
  list_school_finance: SCHOOLS.map((s) => ({
    list_school_id: s.id, workspace_id: WS, app_fee: s.app_fee, fee_waived: s.fee_waived, net_price: s.net_price,
  })),
  requirements: SCHOOLS.flatMap((s, i) => ['Transcript', 'Recommendation'].map((title, j) =>
    row(1000 + i * 2 + j, {
      list_school_id: s.id, title, type: j ? 'recommendation' : 'transcript', status: i % 2 ? 'todo' : 'done',
      due_date: s.round_date, assigned_to: null, essay_id: null, position: j,
    }))),
  essays: ESSAYS,
  essay_drafts: ESSAYS.map((e) => ({
    id: e.active_draft_id, essay_id: e.id, workspace_id: WS, draft_number: 1, name: null, status: 'drafting', content: e.content,
    content_rich: null, frozen: false, frozen_at: null, created_at: MADE,
  })),
  comments: [row(500, {
    entity_type: 'essay', entity_id: id(300), parent_id: null, author_id: COUNSELOR, kind: 'comment', anchor: null, suggestion: null,
    body: 'The repair scene is the strongest part. Could it come first?', status: 'open', visibility: 'shared', tag: null,
    draft_id: id(400), created_at: RECENT, updated_at: RECENT,
  })],
  tasks: [
    ['Ask Mr. Lin for the mid-year report', '2026-12-29'],
    ['Send SAT scores to Massachusetts Institute of Technology', '2026-12-20', id(201)],
    ['FAFSA corrections', '2027-01-11'],
    ['Book a campus visit', '2027-01-04'],
    ['Thank the recommenders', '2027-03-11'],
  ].map(([title, due_date, school], i) =>
    row(600 + i, { title, notes: '', assigned_to: ME, due_date, status: 'todo', list_school_id: school ?? null, position: i, created_by: ME })),
  events: [
    ['Interview with a Yale alum', '2026-12-29', 'visit'], ['SAT', '2026-12-05', 'test'], ['Campus visit', '2026-12-29', 'visit'],
    ['Open house', '2026-12-29', 'other'], ['Portfolio day', '2026-12-29', 'other'], ['Aid night', '2026-12-11', 'aid'],
  ].map(([title, date, kind], i) => row(1100 + i, { title, date, kind, list_school_id: null, notes: '', created_by: ME })),
  scholarships: [
    ['Thomas J. Watson Memorial Scholarship', 11000, '2027-01-11', 'applying'],
    ['Rotary Club', 1500, '2027-03-04', 'found'],
    ['Coca-Cola Scholars', 20000, '2026-12-31', 'won'],
  ].map(([name, amount, deadline, status], i) => row(1200 + i, { name, amount, deadline, status, url: null, notes: '', created_by: ME })),
  decisions: [['accepted', '2026-12-11', 205], ['deferred', '2026-12-15', 202]].map(([outcome, decided_on, school]) => ({
    list_school_id: id(school), workspace_id: WS, outcome, decided_on, deposit_deadline: '2027-05-01', committed: false, notes: '', updated_at: MADE,
  })),
  decision_aid: [{ list_school_id: id(205), workspace_id: WS, coa: 74110, aid_grants: 41110, aid_loans: 5500, aid_work_study: 2500 }],
  notes: [
    note(0, 'essay', 'Opening line idea', 40, 40), note(1, 'todo', 'Before January 11', 300, 60),
    note(2, 'ask', 'Questions for Ms. Reyes', 560, 40), note(3, 'research', 'Studio hours', 0, 0, true),
    note(4, 'visit', 'Visit: May 11', 0, 0, true), note(5, 'note', 'Dorms', 0, 0, true),
    note(6, 'note', 'Clubs', 0, 0, true), note(7, 'note', 'Food', 0, 0, true),
  ],
  note_clusters: [row(790, { author_id: ME, name: 'Rice visit', x: 60, y: 330, z: 9, shared: false })],
  academic_profiles: [{
    workspace_id: WS, gpa_uw: 3.94, gpa_w: 4.41, class_rank: '11 / 411', sat_ebrw: 740, sat_math: 771, act: 34, ap_courses: [],
    coursework: '', notes: '', updated_at: MADE,
  }],
  test_scores: [
    ['sat', '', 740, 771, '2026-10-04'], ['sat', '', 700, 710, '2026-05-02'], ['act', '', 34, null, '2026-06-11'], ['ap', 'Biology', 5, null, '2026-05-11'],
  ].map(([kind, subject, section1, section2, test_date], i) => row(1300 + i, { kind, subject, section1, section2, test_date, planned: false, position: i })),
  courses: ['AP Biology', 'AP Calculus BC', 'English 11 Honors', 'US History'].map((name, i) =>
    row(1400 + i, { name, grade_level: 11, term: 'full_year', grade: 'A', level: i < 2 ? 'ap' : 'honors', subject: 'dcba'[i], position: i })),
  activities_entries: [['Student newspaper', 11, 31], ['Clock repair', 4, 50]].map(([title, hours_per_week, weeks_per_year], i) =>
    row(1500 + i, {
      kind: 'activity', title, organization: 'Alder High', description: 'Editor', grades: '10, 11, 12', hours_per_week, weeks_per_year,
      uc_category: null, position: i,
    })),
  recommenders: [
    ['Bartholomew Lin', 'AP Biology teacher', 'agreed', [id(200), id(201)]], ['Constance Oyelaran-Fitzgerald', 'School counselor', 'asked', []],
  ].map(([name, relationship, status, school_ids], i) =>
    row(1600 + i, { name, relationship, email: `recommender${i}@example.test`, status, school_ids, notes: '' })),
  documents: [['Unofficial transcript, fall 2026.pdf', 'transcript'], ['Resume', 'resume']].map(([name, kind], i) =>
    row(1700 + i, { name, kind, storage_path: null, url: 'https://example.test/file', notes: '', uploaded_by: ME })),
  brag_sheets: [row(1800, {
    template_key: null, template_id: null, title: 'For my biology recommender', target: 'teacher', recommender: 'Bartholomew Lin',
    fields: [{ id: 'q1', label: 'What are you proudest of in this class?', type: 'long' }], answers: { q1: 'The frog lab.' }, status: 'draft',
    document_id: null, created_by: ME, submitted_at: null,
  })],
  conversations: [
    { id: id(1900), workspace_id: WS, kind: 'group', dm_key: null, created_by: ME, created_at: MADE },
    { id: id(1901), workspace_id: WS, kind: 'direct', dm_key: `${ME}:${COUNSELOR}`, created_by: ME, created_at: MADE },
  ],
  conversation_participants: [ME, COUNSELOR].map((user_id) => ({ conversation_id: id(1901), workspace_id: WS, user_id, created_at: MADE })),
  chat_messages: [
    [1900, COUNSELOR, 'Your Rice essay reads well. Can we look at the ending on Tuesday?'],
    [1900, ME, 'Yes! After 4 works, I have the newspaper until then.'],
    [1900, PARENT, 'I sent the aid forms for the University of North Carolina at Chapel Hill last night, so that one is done.'],
    [1901, COUNSELOR, 'One more thing about the transcript.'],
  ].map(([conversation, author_id, body], i) => ({
    id: id(1910 + i), conversation_id: id(conversation), workspace_id: WS, author_id, body, created_at: `2026-12-27T1${i + 2}:05:00Z`,
  })),
  notifications: [1, 2, 3].map((n) => ({
    id: id(800 + n), user_id: ME, workspace_id: WS, kind: 'comment', title: 'Maximiliano left a comment', body: '', link: null, read: false, created_at: RECENT,
  })),
}

const DUE = ['2027-01-01', '2027-01-11', '2026-12-31', '2027-03-11', '2027-02-01']
const CASELOAD = ['Alexandria Montgomery-Whitfield', 'Jamal Okafor', 'Priya Raman', 'Sam Lindqvist', 'Maximiliano Wetherington-Castellanos'].map((name, i) => ({
  workspace_id: id(100 + i), workspace_name: name.split(' ')[0], grad_year: 2027, student_id: id(i ? 20 + i : 1), student_name: name, student_email: null,
  my_role: 'advisor', schools_total: [7, 11, 4, 10, 1][i], schools_submitted: [2, 11, 0, 4, 1][i], reqs_total: 21, reqs_done: 11, reqs_overdue: i,
  overdue_total: i % 2 ? 11 : 0, overdue_oldest: i % 2 ? '2026-12-20' : null, overdue_title: i % 2 ? 'Transcript' : null,
  essays_total: [12, 11, 8, 10, 4][i], essays_not_started: 1, essays_drafting: 2, essays_in_review: 1, essays_final: [4, 7, 1, 0, 3][i],
  drafts_awaiting: i < 3 ? 1 : 0, open_comments: 2, my_pending_requests: i ? 0 : 1, tasks_assigned_to_me: i ? 0 : 1, next_deadline: DUE[i],
  next_deadline_title: 'Yale University', next_deadline_kind: 'round', last_activity_at: i === 3 ? '2026-11-11T12:00:00Z' : RECENT, net_price_total: null,
}))

const RPC = {
  age_confirmed: () => true,
  chat_unread_total: () => 3,
  init_version_doc: () => ({ won: true }),
  open_group_conversation: () => id(1900),
  get_invite_info: () => ({ valid: true, workspace_name: WORKSPACE.name, inviter_name: PEOPLE.student.name, role: 'advisor' }),
  get_counselor_invite_info: () => ({ valid: true, counselor_name: PEOPLE.counselor.name }),
  caseload_summary: (who) => (who === 'counselor' ? CASELOAD : who === 'parent' ? [{ ...CASELOAD[0], my_role: 'supporter' }] : []),
  caseload_upcoming: () => CASELOAD.map((c, i) => ({ workspace_id: c.workspace_id, due: DUE[i], title: SCHOOLS[i].name, kind: 'round', considering: false })),
  review_queue: () => [0, 1, 2].map((i) => ({
    essay_id: ESSAYS[i].id, workspace_id: CASELOAD[i].workspace_id, workspace_name: CASELOAD[i].workspace_name, student_name: CASELOAD[i].student_name,
    title: ESSAYS[i].title, prompt: '', kind: ESSAYS[i].kind, word_limit: ESSAYS[i].word_limit, word_count: [412, 231, 111][i],
    school_name: i ? 'Yale University' : null, draft_id: ESSAYS[i].active_draft_id, draft_number: 1, draft_status: 'awaiting_feedback',
    requested: i === 0, requested_at: `2026-12-2${4 + i}T12:00:00Z`,
  })),
}

/** Who is signed in keeps these in every state: without them no app screen opens at all. */
const IDENTITY = ['profiles', 'workspaces', 'workspace_members']

/** What the browser keeps for a signed-in person, as [key, value] pairs. */
export function signedIn(who, storageKey) {
  const user = authUser(who)
  const session = { access_token: 'x.y.z', refresh_token: 'r', token_type: 'bearer', expires_in: 1e6, expires_at: Date.parse(NOW) / 1000 + 1e6, user }
  return [[storageKey, JSON.stringify(session)], ['quad:ws', WS]]
}
const authUser = (who) => ({
  id: PEOPLE[who].id, aud: 'authenticated', role: 'authenticated', email: PEOPLE[who].email, app_metadata: { provider: 'email' }, user_metadata: {}, created_at: MADE,
})

/** Answers one request to the made-up backend: { status, body }. `state` is 'filled', 'empty' or 'error'. */
export function answer({ method, url, accept = '' }, who, state = 'filled') {
  const { pathname, searchParams } = new URL(url)
  const ok = (body) => ({ status: 200, body })
  const failed = { status: 500, body: { code: 'XX000', message: 'made-up failure', details: null, hint: null } }
  if (pathname.startsWith('/auth/')) return ok(pathname.endsWith('/user') && who ? authUser(who) : {})
  const name = pathname.split('/').pop()
  if (pathname.includes('/rpc/')) {
    if (!name.startsWith('age_') && !name.startsWith('get_')) {
      if (state === 'error') return failed
      if (state === 'empty') return ok(name === 'chat_unread_total' ? 0 : [])
    }
    return ok(RPC[name]?.(who) ?? [])
  }
  if (method !== 'GET' && method !== 'HEAD') return ok([])
  if (state === 'error' && !IDENTITY.includes(name)) return failed
  let rows = state === 'filled' || IDENTITY.includes(name) ? TABLES[name] ?? [] : []
  for (const [column, filter] of searchParams) {
    if (!rows.length || !(column in rows[0])) continue
    const value = (r) => String(r[column])
    if (filter.startsWith('eq.')) rows = rows.filter((r) => value(r) === filter.slice(3))
    else if (filter.startsWith('in.(')) {
      const wanted = filter.slice(4, -1).split(',').map((v) => v.replace(/^"|"$/g, ''))
      rows = rows.filter((r) => wanted.includes(value(r)))
    } else if (filter === 'is.null') rows = rows.filter((r) => r[column] === null)
    else if (filter === 'not.is.null') rows = rows.filter((r) => r[column] !== null)
  }
  if (!accept.includes('pgrst.object')) return ok(rows)
  return rows.length ? ok(rows[0]) : { status: 406, body: { code: 'PGRST116', message: 'no rows', details: '0 rows', hint: null } }
}

/* ---------- the screens ---------- */
const press = (selector) => (page) => page.locator(selector).first().click()
const tab = (name) => (page) => page.getByRole('tab', { name, exact: true }).click()
const button = (name) => (page) => page.getByRole('button', { name, exact: true }).first().click()
const student = (path, more) => ({ who: 'student', path, ...more })

/**
 * name: who is signed in and the address. Optional: `then`, what to do first; `lands`, where a redirect ends;
 * `window`, for a dialog, to photograph what fits in the window and not the whole page behind it.
 */
export const SCREENS = {
  today: student('/app'),
  schools: student('/app/schools'),
  school: student(`/app/schools/${id(202)}`),
  planner: student('/app/planner'),
  calendar: student('/app/calendar', { lands: '/app/planner' }),
  todos: student('/app/tasks', { lands: '/app/planner' }),
  essays: student('/app/essays'),
  essay: student(`/app/essays/${id(300)}`),
  'essay-focus': student(`/app/essays/${id(300)}`, { then: press('.doc-expand') }),
  uc: student('/app/essays/uc'),
  notes: student('/app/notes'),
  'notes-columns': student('/app/notes', { then: tab('Columns') }),
  profile: student('/app/profile'),
  'profile-dialog': student('/app/profile', { then: button('Add activity'), window: true }),
  materials: student('/app/materials'),
  aid: student('/app/aid'),
  decisions: student('/app/decisions'),
  people: student('/app/people'),
  'people-access': student('/app/people', { then: button('Access') }),
  chat: student('/app/chat', {
    // Phones open on the list of conversations.
    then: async (page) => { if (!(await page.locator('.chat-composer').isVisible())) await press('.chat-convos button')(page) },
  }),
  settings: student('/app/settings'),
  'settings-workspace': student('/app/settings', { then: tab('Workspace') }),
  counselor: { who: 'counselor', path: '/app' },
  students: { who: 'counselor', path: '/app/students' },
  'student-file': { who: 'counselor', path: `/app/students/${WS}` },
  parent: { who: 'parent', path: '/app' },
  login: { path: '/login' },
  signup: { path: '/signup' },
  join: { path: '/join/abc' },
  'join-signed-in': { who: 'parent', path: '/join/abc' },
  'counselor-invite': { path: '/counselor-invite/abc' },
  home: { path: '/' },
  'for-counselors': { path: '/for-counselors' },
  pricing: { path: '/pricing' },
  privacy: { path: '/privacy' },
  terms: { path: '/terms' },
}
