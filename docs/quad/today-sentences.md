# Today's sentences: where each fact comes from

Work item #130, slice 1. One row per sentence or line kind that `composeBrief`, `composeCounselorBrief` and
`seasonMarker` (src/lib/brief.ts) can return. Each row gives the condition that shows it, the facts it asserts,
where each fact is loaded, and whether another surface on Today, the roster or the student file loads the same
fact another way. The ids are stable: a later sweep (slice 1, PR B) reuses them as the line's `kind`.

Scope: brief.ts only. Lines built inside StudentDashboard.tsx and CounselorDashboard.tsx (the desk, the KPI row,
the roster) appear here only as siblings. Extracting them is slice 2.

**Flags.** *Gap* = the fact reached the composer through an input a caller could leave out, or through a second
copy of a fact the composer already had. Every gap is closed in this change (see "Inputs" at the end).
*≥2* = the sentence states two or more facts together, so it can contradict itself or a neighbouring line even
when every input is right. Implied negatives count: a branch reached only because earlier branches did not fire
("Nothing is late" in a later branch) asserts that fact too.

**Sources, student** (all in StudentDashboard.tsx unless named):

| Fact | Loaded by |
|---|---|
| schools | `load()`: `list_schools` by workspace, ordered by position |
| essays | `load()`: `essays` by workspace, only when `canView('essays')` |
| dated | `load()` → `fetchDatedItems()` (src/lib/deadlines.ts): rounds, requirements, tasks, events, scholarships, essays |
| incomingComments | `load()`: open essay `comments` (limit 40, only with `canView('essays')`) → `incoming` memo: author ≠ me, essay visible, name via `nameOf(members)` |
| outgoingAsks | `load()`: pending `essay_review_requests` → `outgoing` memo (`requested_by` = me; days from its own `new Date()`) |
| incomingAsks | same query → `incomingAsks` memo (`requested_of` = me) |
| othersInWorkspace | `useWorkspace().members`, minus me |
| firstName | `useWorkspace().profile.name`, first word |
| gradYear | `useWorkspace().workspace.grad_year` (null when no class year is saved) |
| now | the brief's memo: `new Date()` |
| lastFlourishOn | `lastFlourishOn(uid)` in BriefParts.tsx (localStorage) |
| enrollment | `load()`: `decisions` (`committed`, `list_school_id`) and open enrollment `tasks`, the tasks only with both `canView('decisions')` and `canView('planning')` → `enrollmentFor()` (src/lib/enrollment.ts), which holds the one rule Decisions shares. null when there is nothing to say or a read failed (#197) |

**Sources, counselor** (CounselorDashboard.tsx):

| Fact | Loaded by |
|---|---|
| rows | `useCaseload()` (dash/parts.tsx) → `fetchCaseload()` (src/lib/caseload.ts): RPC `caseload_summary` merged with RPC `student_last_chat_at` by `withStudentChat()` |
| per-row late count | `overdueCount(r)` (caseload-signals.ts) |
| per-row last seen | `studentLastSeenAt(r)` (caseload-signals.ts), aged by the brief's own `daysSinceISO` |
| per-row level | `triageFor(r, now)` (caseload-signals.ts) |
| asks of me | rows' `my_pending_requests`, summed in the composer (was a separate `askedOfMe` input, see Inputs) |
| queueLength, firstInQueue | `useReviewQueue()` → `fetchReviewQueue()`: RPC `review_queue`; length and `[0] ?? null` |
| counselorFirstName | `profile.name` → `firstNameOf` |
| now, lastFlourishOn | the brief's memo: `new Date()`; `lastFlourishOn(uid)` |

## Student brief: `composeBrief`

### Frame

| Id | Shows when | Asserts | Loaded from | Sibling loads it another way | Gap | ≥2 |
|---|---|---|---|---|---|---|
| S-dateline | always | today's date | now | "Also this week" (`weekAhead(dated, new Date())`), desk Decisions fact (`waves(schools, new Date())`), ask ages in `outgoing` each take their own `new Date()` | yes (`now?`, closed) | no |
| S-cond-heavy | overdue ≥ 2 | several things late | dated (undone, date before now) | desk Planner fact counts undone dated items (`openDated`), not late ones | no | no |
| S-cond-squall | overdue = 1 | one thing late | dated | as above | no | no |
| S-cond-new | overdue = 0 and fresh (no schools, no essays, no undone dated item) | nothing exists yet | schools, essays, dated | desk Schools / Essays / Planner facts | no | yes |
| S-cond-clear | overdue = 0, not fresh, every lane done | nothing open | lanes below | none | no | yes |
| S-cond-fair | otherwise | some work open, nothing late | lanes below, dated | none | no | yes |
| S-season-wave | a school has a round date today or later | next wave's date and days to it | schools (`round_date`), now | desk Decisions fact picks quiet copy from `waves(schools, new Date())[0]`; "Also this week" reads the same rounds through dated | no | no |
| S-season-marker | no wave; a calendar marker in the class year's cycle within a year (any year if no class year) | the cycle's next landmark and days to it | now, gradYear | Settings (class year), roster `grad_year` from `caseload_summary` | yes (`gradYear?` and `seasonMarker(now, gradYear?)`, closed) | yes (no round date + class year + now) |
| S-season-empty | no wave and no marker in the cycle | nothing (the span is not rendered) | now, gradYear | none | yes (as above, closed) | yes |

### Lane 1: People

| Id | Shows when | Asserts | Loaded from | Sibling loads it another way | Gap | ≥2 |
|---|---|---|---|---|---|---|
| S-people-notes | open feedback by others > 0 (only what `openFeedback` counts on each essay's open version, #136) | top author's name and how many pieces of feedback (PEOPLE_COMMENTS, words from FEEDBACK_COPY, #136); action opens that essay's #feedback when all of it sits on one essay, else the Essays list (#136); how many others wait | incomingComments | the "letters" block on the same page renders `incoming.slice(0, 3)`, the same array. Count is capped by the query's limit 40 | no | yes |
| S-people-asks | no notes; incomingAsks > 0 | N people asked the student to read | incomingAsks | Essays page review queue | no | no |
| S-people-unread | no notes, no asks; unreadMessages ≥ 1 (#186) | how many messages are unread (PEOPLE_UNREAD.body); action opens Messages; never done | unreadMessages (`useChatUnreadCount`, the Messages badge's `chat_unread_total`) | Messages badge, notification bell; "From your people" on the same page shows the same count | no | no |
| S-people-nudge | no notes, no asks, nothing unread; an outgoing ask pending ≥ 5 days | who, how many days, no answer | outgoingAsks (days from the memo's own `new Date()`, not `now`) | none on Today | no | no |
| S-people-solo | none of the above; nobody else in the workspace | the student is alone | othersInWorkspace | desk People fact uses `members.length` (me included) | no | no |
| S-people-pending | none of the above; unreadMessages is null (count not loaded) | no feedback or read requests waiting; messages still loading (PEOPLE_UNREAD.pendingBody); not done (#186) | unreadMessages | Messages badge (not shown until it loads) | no | no |
| S-people-clear | none of the above; unreadMessages is 0 | nothing waits on the student, nobody waits on a reply | incomingComments, incomingAsks, outgoingAsks, unreadMessages | none | no | yes |

### Lane 2: Work

| Id | Shows when | Asserts | Loaded from | Sibling loads it another way | Gap | ≥2 |
|---|---|---|---|---|---|---|
| S-work-late | an undone dated item is before now | its title, days late, school | dated, now | desk Planner fact (`openDated`), "Also this week" (excludes past dates) | no | no |
| S-work-desk | no late item; essays put on the desk today | how many on the desk; first one's word limit | essays (`on_deck_at`), now | desk Essays fact "· N on the desk" via `onDeckToday(essays)` with its own `new Date()` | no | no |
| S-work-pile | none of the above; open writing, all of it supplements | open supplement count, wave, short ones, a batch for tonight | essays, schools (wave), now | desk Essays fact "N open" (`isOpenWriting`) | no | yes |
| S-work-headliner | as above, but a non-supplement is open | the headliner's word count and limit; supplements behind it; wave; short ones; batch | essays, schools, now | desk Essays fact | no | yes |
| S-work-committed | no late item, no desk, no open writing; `enrollment` set (#197) | the committed school, how many of its enrollment to-dos are open; then the next item and when, or that nothing is dated, or that nothing dated is ahead (`NEXT_COMMITTED`). Never that the student has finished applying | enrollment, dated, now | Decisions committed banner (own `decisions` read), Planner To-dos | no | yes |
| S-work-nextup | no late item, no open writing; an undone dated item today or later; `enrollment` is null (#197) | nothing late; the next item and when | dated, now | "Also this week" (same dated, own `new Date()`), desk Planner fact | no | yes |
| S-work-undated | nothing at all is dated (judged before the done filter, #39); `enrollment` is null (#197) | nothing has a date; whether schools exist; the first school without a date | dated, schools | desk Planner `DESK_PLANNER.none`, desk Schools fact | no | yes |
| S-work-alldone | everything dated is done; `enrollment` is null (#197) | every dated item is done, nothing is late | dated | desk Planner `DESK_PLANNER.noneLeft` (#127) | no | yes |

### Lane 3: Shape

| Id | Shows when | Asserts | Loaded from | Sibling loads it another way | Gap | ≥2 |
|---|---|---|---|---|---|---|
| S-shape-empty | no schools | the list is empty | schools | desk Schools fact "none yet" | no | no |
| S-shape-unsorted | a school `needsSorting`: no category, still considering or applying, and nothing committed (#165) | up to two names and the to-sort count | schools, committed (decisions) | desk Schools fact "· N unsorted" via `listDeskFact` (same predicate) | no | no |
| S-shape-sorted | every school has a category | total, reach / target / safety counts, light on safeties | schools via `listBalance` | desk Schools fact "all sorted" | no | yes |
| (no lane) | nothing needs sorting, but a school has no category (#165) | nothing: the lane is dropped, and the deck/headlines below use `ALL_CLEAR.deckNoList` and `OPEN_DESK_NO_LIST`, which say nothing about the list | schools, committed | desk Schools fact "N listed" with no tail | no | no |

### Headline and deck (one pair per brief, first match wins)

| Id | Shows when | Asserts | Loaded from | Sibling loads it another way | Gap | ≥2 |
|---|---|---|---|---|---|---|
| S-head-notes | notes from others > 0 | who wrote, how many notes; deck (PEOPLE_COMMENTS.deck): how many other lanes are open. With incomingAsks > 0 it also says someone is waiting on the student's read, with unreadMessages ≥ 1 it gives the unread count, and with either it never says the rest can wait. "Nothing else needs you today" is said only with no other lane open, no request and unreadMessages 0; with null and no request the quiet deck says only what answering does (#247) | incomingComments, lanes, incomingAsks, unreadMessages | S-people-notes (same array). A request or unread messages show in no lane while feedback holds the people lane, so the deck names them | no | yes |
| S-head-late | no notes; something late | how many late (or the one title); deck: nobody is waiting on a reply, open supplement count; with unreadMessages ≥ 1 the unread count instead, with null neither (PEOPLE_UNREAD.lateDeck, #186) | dated, now, essays, unreadMessages; "nobody waiting" is said only when unreadMessages is 0. incomingAsks and the stale ask are not read here | S-people-asks / S-people-nudge in the same brief | no | yes |
| S-head-writing | no notes, nothing late; desk or open writing | desk count, or open supplements / pieces and the wave; deck: nothing late and nobody waiting (PEOPLE_UNREAD.writingDeck when unreadMessages is not 0) | essays, schools, now, unreadMessages; "nobody waiting" as in S-head-late | S-people-asks / S-people-nudge; desk Essays fact | no | yes |
| S-head-dayone | none of the above; no schools | first name; nothing late because nothing is listed | firstName, schools | S-shape-empty, desk Schools fact | no | yes |
| S-head-unsorted | none of the above; a school `needsSorting` (#165) | nothing late, nobody waiting on you (PEOPLE_UNREAD.unsortedHeadline when unreadMessages is not 0); deck: unsorted count | schools, unreadMessages; "nobody waiting" as in S-head-late | S-shape-unsorted, S-people-asks | no | yes |
| S-head-allclear | none of the above; every lane done | no feedback waiting, nothing late, list sorted; flourish only when the gate allows | lanes, firstName, lastFlourishOn, now | none | yes (`lastFlourishOn?`, closed) | yes |
| S-head-open-asks | none of the above; a lane open; incomingAsks > 0 | nothing late; someone is waiting on a read; list sorted, no writing open | incomingAsks, lanes | S-people-asks | no | yes |
| S-head-open-unread | as above; no asks; unreadMessages ≥ 1 | nothing late, list sorted; one thing open: Messages (#186). With `enrollment` set the deck is `NEXT_COMMITTED.unreadDeck`: start with Messages, N enrollment to-dos open too (#197) | unreadMessages, lanes, enrollment | S-people-unread | no | yes |
| S-head-open-committed | as above; no asks, no unread messages; `enrollment` set (#197) | nothing late; how many enrollment to-dos are open; deck: where they are, and that the next date is below when there is one. Never how many things are open in total | enrollment, dated | S-work-committed (same input) | no | yes |
| S-head-open-undated | as above; no asks; work lane open and nothing dated; `enrollment` is null (#197) | list sorted; no school has a deadline | dated, schools | S-work-undated, desk Planner fact | no | yes |
| S-head-open-nudge | as above; a stale outgoing ask; `enrollment` is null (#197) | nothing late, list sorted; a read hasn't come back | outgoingAsks | S-people-nudge | no | yes |
| S-head-open-solo | as above; alone in the workspace; `enrollment` is null (#197) | nothing late, list sorted; one thing open (who else should see this) | othersInWorkspace | S-people-solo, desk People fact | no | yes |
| S-head-open-pending | as above; unreadMessages is null; `enrollment` is null (#197) | nothing late, list sorted; messages still loading (#186) | unreadMessages | S-people-pending | no | yes |
| S-head-open-other | as above; any other open lane; `enrollment` is null (#197) | nothing late, list sorted; one thing open | lanes | none | no | yes |

"list sorted" in S-head-allclear and S-head-open-* holds only when every school has a category. When nothing needs sorting but a school is uncategorised (past applying, or a commitment), the same rows use `ALL_CLEAR.deckNoList` and `OPEN_DESK_NO_LIST`, the same lines with the list clause cut (#165).

## Season line only: `seasonMarker(now, gradYear)`

Covered by S-season-marker and S-season-empty. Its one caller in src is `composeBrief`. `gradYear` is a required
parameter: `null` means "no class year saved", and only then is any year's cycle used.

## Counselor brief: `composeCounselorBrief`

| Id | Shows when | Asserts | Loaded from | Sibling loads it another way | Gap | ≥2 |
|---|---|---|---|---|---|---|
| C-dateline | always | today's date | now | the roster's `daysUntil` / `daysSince` and the horizon each use their own `new Date()`; KPI `totalsFor` calls `triageFor(r)` with its default now | yes (`now?`, closed) | no |
| C-cond-* (heavy, squall, clear, fair) | by late items (sum of `overdueCount`) and open lanes | how late the caseload is | rows | KPI "Past due" `totals.overdue` (same `overdueCount`) | no | yes (clear, fair) |
| C-season | always | number of students | rows.length | KPI "Students" (`totals.students`) | no | no |
| C-people-lead | a student's triage is urgent | the lead's things past due, weeks quiet, deadline, or the triage label | rows: `overdueCount`, `studentLastSeenAt` aged by `daysSinceISO`, `next_deadline`, `triageFor(r, now)` | roster Status (`statusOf(level)`), KPI "Need you" (`triageFor(r)` with default now), roster Last seen (`daysSince`) | no | yes |
| C-people-roster | no urgent student | nothing past due; how many have a deadline soon (`COUNSELOR_ROSTER.soon`, #145) and how many have no schools (`noList`); quiet students are left to "The quiet" | rows via `triageFor` and `deadlineSoon` ("nothing past due" relies on every late row being urgent) | KPI "Past due", KPI "Need you" | no | yes |
| C-work-queue | queueLength > 0 | how many students asked me directly; the size of the job | queue (length, `[0]` for the link) **and** rows (`my_pending_requests > 0`) | KPI "Essays to read" (`queue.length`), "Waiting on you" list (same queue) | yes (`firstInQueue?`, closed) | yes (two sources) |
| C-work-queue-empty | queueLength = 0 | every essay waiting on me has been read | queue length only | rows' `my_pending_requests` (KPI tone, `totals.askedOfMe`) count asks another way | no | no |
| C-shape-quiet | a student's last seen ≥ 14 days | up to two names and the count gone quiet | rows: `studentLastSeenAt` aged by `daysSinceISO` (floor of ms), literal 14 | KPI "Gone quiet" and the roster filter use `QUIET_DAYS` and `daysSince` | no | no |
| C-shape-notstarted | none quiet; a student never active | names and count not started | rows: `studentLastSeenAt` is null | roster Last seen "never" (`lastSeenText(null)`) | no | no |
| C-shape-alltouched | none quiet, none never active | everyone touched their application this fortnight | rows | KPI "Gone quiet" is 0 | no | yes |
| C-head-lead | an urgent student | name, next deadline title and when; deck: how many more are behind, queue size, how many others are moving | rows, `triageFor`, queue length; "moving" = not urgent and ever active (`calm`) | roster Status, KPI "Need you", C-shape-quiet (a quiet student also counts in `calm`) | no | yes |
| C-head-reading | no urgent student; queue > 0 | nobody past due; N essays wait | rows, queue length | KPI "Past due", KPI "Essays to read" | no | yes |
| C-head-calm | no urgent student; queue empty | N students, nothing past due. If any row meets `deadlineSoon` (8–21 days, open work; #145): `COUNSELOR_DECK.deadlineSoon(n)` and never a flourish. Otherwise queue empty, nothing slipped; flourish only when the gate allows (late items, queue + asks of me, lastFlourishOn) | rows, queue length, asks of me (from rows), lastFlourishOn, now | KPI row | yes (`askedOfMe` second copy and `lastFlourishOn?`, closed) | yes |

## Inputs flagged and what changed

| Input | Was | Now | Why |
|---|---|---|---|
| `BriefInput.gradYear` | `gradYear?: number \| null` | `gradYear: number \| null` | #97 came back through any caller that left it out; season fell back to any year's cycle |
| `seasonMarker(now, gradYear)` | `gradYear?` | required | same fact, same reason |
| `BriefInput.now`, `CounselorBriefInput.now` | `now?: Date`, `input.now ?? new Date()` | `now: Date`, no fallback | "today" was taken in two places; the caller now passes the one its memo uses |
| `lastFlourishOn` (both) | optional | `string \| null` | the flourish gate is part of S-head-allclear and C-head-calm; null means "never shown" |
| `CounselorBriefInput.firstInQueue` | optional | `… \| null` | C-work-queue's link (#75); the roster fallback is for null only |
| `CounselorBriefInput.askedOfMe` | separate input from `totalsFor(rows)` | removed; the composer sums `my_pending_requests` | the same fact loaded twice could disagree with the rows |
| `BriefInput.requirements`, `.tasks` | passed | removed | no sentence read them. The dashboard keeps its requirements query (desk Planner fact) and drops its tasks query; dated tasks still arrive through `fetchDatedItems`. #197 added a narrower one: the enrollment to-dos, for `enrollment` |

Not flagged: CaseloadRow's optional columns (`overdue_total`, `student_last_active_at`, `next_deadline_kind`). The
brief and the roster both read them through `overdueCount()` and `studentLastSeenAt()`, so the page has one
definition. Making them required belongs to `fetchCaseload`, outside this slice.

## Gate A

Rows flagged ≥2: **32** of 48 (student 24 of 35, counselor 8 of 13; C-cond-* is one row for the four condition
kinds, flagged because clear and fair combine facts). Counted with
`grep "^| S-" docs/quad/today-sentences.md` and the same for `C-`. It is not 0, so the fixtures and sweep (PR B) go
ahead once the PM posts the count on #130.

Rows whose "Sibling" column names a different loading path for the same fact are where slice 2 and PR B should
look first: "today" taken in several places, quiet as `≥ 14` by `daysSinceISO` here and `QUIET_DAYS` by
`daysSince` on the KPI row, `triageFor` with and without `now`, and the "nobody is waiting" claims in S-head-late,
S-head-writing and S-head-unsorted, which read only the notes. These were read from the code, not run, so they
are candidates for the sweep, not contradictions yet.
