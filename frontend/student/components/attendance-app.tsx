"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react"
import jsQR from "jsqr"
import {
  Activity,
  ArrowDown,
  ArrowUpRight,
  Bluetooth,
  BookOpen,
  CalendarDays,
  Camera,
  CameraOff,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleHelp,
  Clock3,
  Fingerprint,
  Home,
  ImageUp,
  KeyRound,
  LockKeyhole,
  MapPin,
  QrCode,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  Sparkles,
  UserRound,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  ApiError,
  BleUnsupportedError,
  changeStudentPassword,
  enrollBiometricPasskey,
  fetchSessionRequirements,
  fetchStudentDashboard,
  isAuthError,
  isPlatformBiometricAvailable,
  isWebBluetoothSupported,
  login,
  markAttendance,
  requestBiometricAssertion,
  scanBleProximity,
  verifyToken,
  type ActiveSessionItem,
  type AttendanceStatus,
  type BiometricProof,
  type BleProof,
  type HistoryItem,
  type MarkResponse,
  type SessionBleRequirements,
  type StudentDashboardData,
  type StudentPasskey,
  type StudentProfile,
  type SubjectItem,
  type SubjectStatus,
} from "@/lib/api"

type View = "Home" | "Scan QR" | "History" | "Profile"

interface SubjectAttendanceSummary {
  subject_id: string
  subject_name: string
  attended: number
  missed: number
  total: number
  percentage: number
  teachers: string[]
  slotsCount: number
  sessions: HistoryItem[]
  goalHint: string
  goalTone: "healthy" | "warning" | "neutral"
}

function buildSubjectAttendanceSummaries(
  subjects: SubjectItem[],
  history: HistoryItem[]
): SubjectAttendanceSummary[] {
  const historyBySubject = new Map<string, HistoryItem[]>()
  for (const row of history) {
    const key = row.subject_id.trim()
    const bucket = historyBySubject.get(key)
    if (bucket) {
      bucket.push(row)
    } else {
      historyBySubject.set(key, [row])
    }
  }

  const buckets = new Map<
    string,
    {
      subject_id: string
      subject_name: string
      attended: number
      missed: number
      total: number
      teachers: Set<string>
      slotsCount: number
    }
  >()

  for (const item of subjects) {
    const key = item.subject_id.trim()
    const attended = Number(item.attended ?? 0)
    const total = Number(item.total ?? 0)
    const missed = typeof item.missed === "number" ? Number(item.missed) : Math.max(0, total - attended)
    const existing = buckets.get(key)
    if (existing) {
      existing.attended += attended
      existing.missed += missed
      existing.total += total
      existing.slotsCount += 1
      if (item.teacher_name?.trim()) existing.teachers.add(item.teacher_name.trim())
    } else {
      const teachers = new Set<string>()
      if (item.teacher_name?.trim()) teachers.add(item.teacher_name.trim())
      buckets.set(key, {
        subject_id: key,
        subject_name: item.subject_name,
        attended,
        missed,
        total,
        teachers,
        slotsCount: 1,
      })
    }
  }

  for (const row of history) {
    const key = row.subject_id.trim()
    if (!buckets.has(key)) {
      const subjectRows = historyBySubject.get(key) ?? []
      const attended = subjectRows.filter((entry) => entry.status === "PRESENT").length
      const missed = subjectRows.filter((entry) => entry.status === "ABSENT").length
      const teachers = new Set<string>()
      if (row.teacher_name?.trim()) teachers.add(row.teacher_name.trim())
      buckets.set(key, {
        subject_id: key,
        subject_name: row.subject_name,
        attended,
        missed,
        total: attended + missed,
        teachers,
        slotsCount: 0,
      })
    }
  }

  return Array.from(buckets.values()).map((entry) => {
    const percentage = entry.total > 0 ? Math.round((entry.attended / entry.total) * 100) : 0
    let goalHint = "No sessions recorded yet"
    let goalTone: "healthy" | "warning" | "neutral" = "neutral"
    if (entry.total > 0) {
      if (4 * entry.attended < 3 * entry.total) {
        const needed = Math.max(1, 3 * entry.total - 4 * entry.attended)
        goalHint = `Attend ${needed} more ${needed === 1 ? "class" : "classes"} to reach 75%`
        goalTone = "warning"
      } else {
        const buffer = Math.max(0, Math.floor((4 * entry.attended - 3 * entry.total) / 3))
        goalHint =
          buffer > 0
            ? `Safe · Can miss ${buffer} ${buffer === 1 ? "class" : "classes"} & stay ≥75%`
            : "On 75% border · Attend next class"
        goalTone = "healthy"
      }
    }

    return {
      subject_id: entry.subject_id,
      subject_name: entry.subject_name,
      attended: entry.attended,
      missed: entry.missed,
      total: entry.total,
      percentage,
      teachers: Array.from(entry.teachers),
      slotsCount: entry.slotsCount,
      sessions: historyBySubject.get(entry.subject_id) ?? [],
      goalHint,
      goalTone,
    }
  })
}

const STORAGE_TOKEN_KEY = "sp_student_token"
const STORAGE_DEMO_KEY = "sp_student_demo_mode"
const DEFAULT_DEMO_MODE = process.env.NEXT_PUBLIC_DEMO_MODE === "true"

const navigation: { label: View; icon: typeof Home }[] = [
  { label: "Home", icon: Home },
  { label: "Scan QR", icon: QrCode },
  { label: "History", icon: CalendarDays },
  { label: "Profile", icon: UserRound },
]

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return "SP"
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase()
}

function getTodayLabel(): string {
  return new Date()
    .toLocaleDateString("en-US", {
      weekday: "long",
      month: "short",
      day: "numeric",
      year: "numeric",
    })
    .toUpperCase()
}

function getTodayWeekdayName(): string {
  return new Date().toLocaleDateString("en-US", { weekday: "long" })
}

function isSubjectToday(classDay: string | undefined, todayWeekday: string): boolean {
  const normalized = (classDay ?? "").trim().toLowerCase()
  if (!normalized) return false
  const todayLower = todayWeekday.toLowerCase()
  return normalized === "today" || normalized === todayLower || normalized === todayLower.slice(0, 3)
}

function parseTimeToMinutes(value: string): number | null {
  const match = /^\s*(\d{1,2}):(\d{2})(?:\s*(AM|PM))?\s*$/i.exec(value)
  if (!match) return null
  let hours = Number(match[1])
  const minutes = Number(match[2])
  const meridiem = match[3]?.toUpperCase()
  if (Number.isNaN(hours) || Number.isNaN(minutes) || minutes < 0 || minutes > 59) return null
  if (meridiem) {
    if (hours < 1 || hours > 12) return null
    if (meridiem === "AM" && hours === 12) hours = 0
    else if (meridiem === "PM" && hours !== 12) hours += 12
  } else if (hours < 0 || hours > 23) {
    return null
  }
  return hours * 60 + minutes
}

function isSubjectCurrentNow(subject: SubjectItem, todayWeekday: string, nowMinutes: number): boolean {
  if (!isSubjectToday(subject.class_day, todayWeekday)) return false
  const start = parseTimeToMinutes(subject.start_time)
  const end = parseTimeToMinutes(subject.end_time)
  if (start === null || end === null) return false
  return nowMinutes >= start && nowMinutes < end
}

function getGreeting(): string {
  const hour = new Date().getHours()
  if (hour < 12) return "Good morning,"
  if (hour < 17) return "Good afternoon,"
  return "Good evening,"
}

function formatSessionDate(value: string): string {
  const trimmed = value.trim()
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
  if (!isoMatch) return trimmed || "—"

  const year = Number(isoMatch[1])
  const month = Number(isoMatch[2])
  const day = Number(isoMatch[3])
  const parsed = new Date(year, month - 1, day)
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return trimmed
  }

  const today = new Date()
  const isToday =
    parsed.getFullYear() === today.getFullYear() &&
    parsed.getMonth() === today.getMonth() &&
    parsed.getDate() === today.getDate()

  if (isToday) {
    return `Today, ${parsed.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
    })}`
  }

  return parsed.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  })
}

function formatPasskeyDate(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ""
  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) return trimmed
  return parsed.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  })
}

function StatusPill({ status }: { status: SubjectStatus }) {
  return (
    <span className={`status-pill ${status.toLowerCase()}`}>
      <span />
      {status}
    </span>
  )
}

function Header({
  view,
  student,
  demoMode,
  onNavigate,
}: {
  view: View
  student: StudentProfile
  demoMode: boolean
  onNavigate: (view: View) => void
}) {
  const classLabel = [student.branch, student.section].filter(Boolean).join("-") || `Class ${student.class_id}`
  const fullBatchLabel = student.lab_batch ? `${classLabel} · Batch ${student.lab_batch}` : classLabel
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <button className="brand" onClick={() => onNavigate("Home")} aria-label="Smart Presence home">
          <span className="brand-mark">
            <Activity size={17} />
          </span>
          <span>Smart Presence</span>
        </button>
        <div className="topbar-right">
          <span className={`mobile-mode-pill${demoMode ? " is-demo" : ""}`}>
            <i />
            {demoMode ? "DEMO" : "LIVE"}
          </span>
          <span className="batch-chip" title={fullBatchLabel}>
            <span className="batch-dot" />
            <span className="batch-chip-text">
              {classLabel}
              {student.lab_batch ? (
                <>
                  {" "}
                  <i /> Batch {student.lab_batch}
                </>
              ) : null}
            </span>
          </span>
          <button className="avatar" onClick={() => onNavigate("Profile")} aria-label="Open student profile">
            {getInitials(student.student_name)}
          </button>
        </div>
      </div>
      {view !== "Home" && (
        <div className="mobile-title">
          <span>{view === "Scan QR" ? "CHECK-IN" : view === "History" ? "YOUR RECORD" : "STUDENT ACCOUNT"}</span>
          <strong>
            {view === "Scan QR"
              ? "Classroom check-in"
              : view === "History"
                ? "Attendance history"
                : "Student profile"}
          </strong>
        </div>
      )}
    </header>
  )
}

function SectionHeading({
  number,
  title,
  trailing,
}: {
  number: string
  title: string
  trailing?: React.ReactNode
}) {
  return (
    <div className="section-heading">
      <h2>
        <span>{number}.</span> {title}
      </h2>
      {trailing}
    </div>
  )
}

function LoginScreen({
  initialDemoMode,
  restoreError,
  retryingRestore,
  sessionNotice,
  onRetryRestore,
  onDismissRestore,
  onLogin,
}: {
  initialDemoMode: boolean
  restoreError?: string
  retryingRestore?: boolean
  sessionNotice?: string
  onRetryRestore?: () => void
  onDismissRestore?: () => void
  onLogin: (enrollment: string, password: string, demo: boolean) => Promise<void>
}) {
  const [enrollment, setEnrollment] = useState(initialDemoMode ? "TEST001" : "")
  const [password, setPassword] = useState(initialDemoMode ? "student123" : "")
  const [demoMode, setDemoMode] = useState(initialDemoMode)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState("")

  function handleDemoToggle(checked: boolean) {
    setDemoMode(checked)
    if (checked) {
      if (!enrollment.trim()) setEnrollment("TEST001")
      if (!password) setPassword("student123")
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSubmitting(true)
    setError("")
    try {
      await onLogin(enrollment.trim() || (demoMode ? "TEST001" : ""), password, demoMode)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to sign in")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="login-main">
      {restoreError && (
        <aside className="retry-banner" role="alert">
          <div className="retry-banner-copy">
            <strong>Couldn&apos;t restore your session</strong>
            <small>{restoreError}</small>
          </div>
          <div className="retry-banner-actions">
            {onRetryRestore && (
              <button
                type="button"
                className="retry-button"
                onClick={onRetryRestore}
                disabled={retryingRestore}
              >
                <RefreshCw size={12} />
                {retryingRestore ? "Retrying…" : "Retry"}
              </button>
            )}
            {onDismissRestore && (
              <button
                type="button"
                className="retry-dismiss"
                onClick={onDismissRestore}
                aria-label="Clear saved session"
              >
                <X size={13} />
              </button>
            )}
          </div>
        </aside>
      )}
      {!restoreError && sessionNotice && (
        <aside className="retry-banner" role="status">
          <div className="retry-banner-copy">
            <strong>Session ended</strong>
            <small>{sessionNotice}</small>
          </div>
        </aside>
      )}
      <div className="login-intro">
        <span className="eyebrow">SMART PRESENCE · STUDENT PORTAL</span>
        <h1>
          Your campus,
          <br />
          in sync.
        </h1>
        <p>One check-in at a time. Keep track of every class and stay on course.</p>
      </div>
      <form className="login-card" onSubmit={submit}>
        <SectionHeading number="01" title="Student Login" />
        <label className="field-label" htmlFor="enrollment">
          ENROLLMENT NO. <span>REQUIRED</span>
        </label>
        <input
          className="text-input"
          id="enrollment"
          autoComplete="username"
          value={enrollment}
          onChange={(event) => setEnrollment(event.target.value)}
          placeholder="e.g. TEST001"
          required={!demoMode}
        />
        <label className="field-label password-label" htmlFor="password">
          PASSWORD <span>REQUIRED</span>
        </label>
        <input
          className="text-input"
          id="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="Enter your password"
          required={!demoMode}
        />
        <label className="demo-toggle">
          <span className="toggle-copy">
            <strong>Demo Mode (No Backend)</strong>
            <small>Explore with sample student data</small>
          </span>
          <input
            type="checkbox"
            checked={demoMode}
            onChange={(event) => handleDemoToggle(event.target.checked)}
            aria-label="Demo Mode (No Backend)"
          />
          <span className="toggle-ui" />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <Button className="login-button" type="submit" disabled={submitting}>
          {submitting ? "Signing in…" : "Sign in to dashboard"}
          <ChevronRight data-icon="inline-end" />
        </Button>
        <p className="login-note">
          <LockKeyhole size={13} /> Secure student access
        </p>
      </form>
      <div className="login-footer">
        <span>SP</span>
        <p>Made for the moments between classes.</p>
        <span className="footer-session">SESSION 2026—27</span>
      </div>
    </main>
  )
}

function HomeDashboard({
  dashboard,
  onNavigate,
  onInspectSubject,
}: {
  dashboard: StudentDashboardData
  onNavigate: (view: View) => void
  onInspectSubject: (subjectId: string) => void
}) {
  const [reminderVisible, setReminderVisible] = useState(true)
  const [scheduleFilter, setScheduleFilter] = useState<"auto" | "today" | "all">("auto")
  const [expandedSubjectId, setExpandedSubjectId] = useState<string | null>(null)
  const [bleSupported, setBleSupported] = useState<boolean | null>(null)
  const [nowMinutes, setNowMinutes] = useState(() => {
    const now = new Date()
    return now.getHours() * 60 + now.getMinutes()
  })
  const { student, active_session: activeSession, subjects, history } = dashboard
  const subjectSummaries = useMemo(
    () => buildSubjectAttendanceSummaries(subjects, history),
    [subjects, history]
  )
  const todayWeekday = getTodayWeekdayName()
  const todaySubjects = useMemo(
    () => subjects.filter((subject) => isSubjectToday(subject.class_day, todayWeekday)),
    [subjects, todayWeekday]
  )
  const hasClassesToday = todaySubjects.length > 0
  const activeScheduleTab: "today" | "all" =
    scheduleFilter === "auto" ? (hasClassesToday ? "today" : "all") : scheduleFilter
  const displayedSubjects = activeScheduleTab === "today" ? todaySubjects : subjects

  useEffect(() => {
    setBleSupported(isWebBluetoothSupported())
    const intervalId = window.setInterval(() => {
      const now = new Date()
      setNowMinutes(now.getHours() * 60 + now.getMinutes())
    }, 60_000)
    return () => window.clearInterval(intervalId)
  }, [])
  const overallPct = Math.min(100, Math.max(0, dashboard.overall_percentage))
  const attended = dashboard.total_attended
  const total = dashboard.total_classes
  const missed = dashboard.total_missed
  const classLabel = [student.branch, student.section].filter(Boolean).join("-") || `Class ${student.class_id}`

  const below75 = total > 0 && 4 * attended < 3 * total
  const classesNeededFor90 =
    total > 0 && 10 * attended < 9 * total ? Math.max(1, 9 * total - 10 * attended) : 0
  const classesNeededFor75 =
    below75 ? Math.max(1, 3 * total - 4 * attended) : 0

  const stats = [
    {
      title: "Overall attendance",
      number: `${overallPct}%`,
      note:
        total === 0
          ? "No sessions yet"
          : !below75
            ? "On track this term"
            : "Below 75% target",
      icon: Activity,
      className: "peach",
    },
    {
      title: "Classes attended",
      number: `${attended} / ${total}`,
      note: total > 0 ? `${attended} sessions present` : "No sessions yet",
      icon: Check,
      className: "lilac",
    },
    {
      title: "BLE proximity",
      number:
        bleSupported === null
          ? "Checking…"
          : activeSession?.ble_required
            ? bleSupported
              ? "Beacon Active"
              : "Unsupported"
            : bleSupported
              ? "Web BLE"
              : "Unsupported",
      note:
        bleSupported === null
          ? "Checking Web Bluetooth"
          : bleSupported
            ? "Supported on this browser"
            : activeSession?.ble_required
              ? "Beacon Active · iOS Safari / non-BLE"
              : "iOS Safari / non-BLE",
      icon: Bluetooth,
      className: "ice",
    },
    {
      title: "Classes missed",
      number: `${missed}`,
      note:
        total === 0
          ? "No sessions yet"
          : missed === 0
            ? "Perfect attendance"
            : "Keep an eye on this",
      icon: X,
      className: "rose",
    },
  ]

  return (
    <>
      <section className="home-intro">
        <span className="eyebrow">{getTodayLabel()}</span>
        <h1>
          {getGreeting()}
          <br />
          <span>{student.student_name}</span>
          <Sparkles className="hello-mark" size={16} />
        </h1>
        <p>Small steps make a semester.</p>
      </section>

      {activeSession ? (
        <section className="hero-card">
          <div className="hero-top">
            <span className="live-pill">
              <i /> CLASS IN SESSION
            </span>
            <div className="hero-top-right">
              {activeSession.already_marked && (
                <span className="marked-badge">
                  <Check size={10} /> Already Marked
                </span>
              )}
              <span className="hero-session">SESSION {String(activeSession.session_id).padStart(2, "0")}</span>
            </div>
          </div>
          <div className="hero-title">
            <span className="subject-code">{activeSession.subject_id}</span>
            <h2>{activeSession.subject_name}</h2>
          </div>
          <div className="hero-meta">
            <span>
              <MapPin size={14} /> Room {activeSession.room_no}
            </span>
            <span>{classLabel}</span>
            {activeSession.lab_batch && <span>Batch {activeSession.lab_batch}</span>}
          </div>
          <div className="checkin-box">
            <div className="checkin-meta">
              <span className="qr-badge">
                <QrCode size={17} />
              </span>
              <span className="window-pill">
                <Clock3 size={12} /> {activeSession.start_time} – {activeSession.end_time}
              </span>
            </div>
            {activeSession.already_marked ? (
              <Button className="checkin-button" onClick={() => onNavigate("History")}>
                Already Marked · View History <ChevronRight data-icon="inline-end" />
              </Button>
            ) : (
              <Button className="checkin-button" onClick={() => onNavigate("Scan QR")}>
                Scan QR to Mark Present <ChevronRight data-icon="inline-end" />
              </Button>
            )}
          </div>
        </section>
      ) : (
        <section className="hero-card">
          <div className="hero-top">
            <span className="hero-session">LIVE STATUS</span>
            <span className="hero-session">{classLabel}</span>
          </div>
          <div className="hero-title">
            <span className="subject-code">STANDBY</span>
            <h2>No active class session</h2>
          </div>
          <div className="hero-meta">
            <span>Open Scan QR to scan your classroom QR code</span>
          </div>
          <div className="checkin-box">
            <div className="checkin-meta">
              <span className="qr-badge">
                <QrCode size={17} />
              </span>
              <span className="window-pill">
                <Clock3 size={12} /> Ready for check-in
              </span>
            </div>
            <Button className="checkin-button" onClick={() => onNavigate("Scan QR")}>
              Open QR Check-In <ChevronRight data-icon="inline-end" />
            </Button>
          </div>
        </section>
      )}

      <div className="stat-grid">
        {stats.map(({ title, number, note, icon: Icon, className }) => (
          <article className={`stat-tile ${className}`} key={title}>
            <span className="tile-icon">
              <Icon size={16} />
            </span>
            <strong>{number}</strong>
            <span className="tile-title">{title}</span>
            <small>{note}</small>
          </article>
        ))}
      </div>

      <section className="target-card">
        <div className="target-heading">
          <span>
            <strong>75%</strong> Minimum Target
          </span>
          <span className={`target-percent${below75 ? " warning" : ""}`}>
            {overallPct}% <ArrowUpRight size={13} />
          </span>
        </div>
        <div className="target-track">
          <span className={below75 ? "warning" : ""} style={{ width: `${overallPct}%` }} />
          <i style={{ left: "75%" }} />
        </div>
        <div className="target-foot">
          <span>0%</span>
          <span>
            {total === 0
              ? "Attendance target tracking begins after your first recorded class."
              : !below75
                ? "Attendance stays healthy above 75%"
                : "Attend upcoming classes to reach 75%"}
          </span>
          <span>100%</span>
        </div>
      </section>

      <section className="schedule-section">
        <SectionHeading
          number="01"
          title={activeScheduleTab === "today" ? "Today's Schedule" : "Weekly Timetable"}
          trailing={
            <button className="small-action" onClick={() => onNavigate("History")}>
              History <ChevronRight size={13} />
            </button>
          }
        />
        <div className="schedule-pills" role="tablist" aria-label="Schedule filter">
          <button
            type="button"
            role="tab"
            aria-selected={activeScheduleTab === "today"}
            className={activeScheduleTab === "today" ? "selected" : ""}
            onClick={() => setScheduleFilter("today")}
          >
            Today
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeScheduleTab === "all"}
            className={activeScheduleTab === "all" ? "selected" : ""}
            onClick={() => setScheduleFilter("all")}
          >
            All Slots
          </button>
        </div>
        {activeScheduleTab === "all" && !hasClassesToday && subjects.length > 0 && (
          <p className="schedule-note">
            No classes scheduled for {todayWeekday} — showing all subjects.
          </p>
        )}
        {displayedSubjects.length > 0 ? (
          <div className="schedule-list">
            {displayedSubjects.map((subject, index) => {
              const pct =
                typeof subject.percentage === "number"
                  ? Math.round(subject.percentage)
                  : subject.total > 0
                    ? Math.round((subject.attended / subject.total) * 100)
                    : 0
              const rowStatus = subject.status ?? (subject.total === 0 ? "PENDING" : undefined)
              const isCurrent = isSubjectCurrentNow(subject, todayWeekday, nowMinutes)

              return (
                <article className="schedule-row" key={`${subject.subject_id}-${subject.start_time}-${index}`}>
                  <div className={`schedule-time ${isCurrent ? "is-current" : ""}`}>
                    {subject.start_time}
                    <span>{subject.end_time}</span>
                  </div>
                  <div className={`schedule-rail ${isCurrent ? "is-current" : ""}`} />
                  <div className="schedule-subject">
                    <div className="schedule-code-line">
                      <span className="subject-code">{subject.subject_id}</span>
                      <span className="room-label">
                        <MapPin size={11} /> {subject.room_no}
                      </span>
                      {activeScheduleTab === "all" &&
                        subject.class_day &&
                        subject.class_day.toLowerCase() !== "today" && (
                          <span className="room-label">· {subject.class_day}</span>
                        )}
                    </div>
                    <strong>{subject.subject_name}</strong>
                    <small>
                      {subject.teacher_name}
                      {subject.lab_batch ? ` · Lab ${subject.lab_batch}` : ""}
                      {subject.total > 0 ? ` · ${subject.attended}/${subject.total}` : ""}
                    </small>
                  </div>
                  <div className="schedule-trailing">
                    {rowStatus ? (
                      <StatusPill status={rowStatus} />
                    ) : (
                      <span className="subject-code">
                        {subject.attended}/{subject.total}
                      </span>
                    )}
                    {subject.total > 0 && <span className="schedule-pct">{pct}%</span>}
                  </div>
                </article>
              )
            })}
          </div>
        ) : (
          <p className="empty-state">
            {activeScheduleTab === "today"
              ? `No classes scheduled for ${todayWeekday}.`
              : "No classes scheduled right now."}
          </p>
        )}
      </section>

      <section className="schedule-section" aria-label="Subject-wise detailed attendance">
        <SectionHeading
          number="02"
          title="Subject-Wise Attendance"
          trailing={
            <button className="small-action" onClick={() => onNavigate("History")}>
              All logs <ChevronRight size={13} />
            </button>
          }
        />
        {subjectSummaries.length > 0 ? (
          <div className="subject-breakdown-list">
            {subjectSummaries.map((summary) => {
              const isExpanded = expandedSubjectId === summary.subject_id
              const barWidth = Math.min(100, Math.max(0, summary.percentage))
              const recentSessions = summary.sessions.slice(0, 5)
              return (
                <article className="subject-detail-card" key={summary.subject_id}>
                  <div className="subject-detail-top">
                    <div className="subject-detail-badges">
                      <span className="subject-code">{summary.subject_id}</span>
                      {summary.slotsCount > 0 && (
                        <span className="room-label">
                          {summary.slotsCount} {summary.slotsCount === 1 ? "slot/wk" : "slots/wk"}
                        </span>
                      )}
                    </div>
                    <span className={`subject-pct-pill ${summary.goalTone}`}>
                      {summary.total > 0 ? `${summary.percentage}%` : "—"}
                    </span>
                  </div>
                  <div className="subject-detail-title">
                    <strong>{summary.subject_name}</strong>
                    {summary.teachers.length > 0 && <small>{summary.teachers.join(" · ")}</small>}
                  </div>
                  <div className="subject-metrics-row">
                    <span>
                      <strong>{summary.attended}</strong> Present
                    </span>
                    <span>
                      <strong>{summary.missed}</strong> Missed
                    </span>
                    <span>
                      <strong>{summary.total}</strong> Conducted
                    </span>
                  </div>
                  <div className="subject-progress-track" aria-label={`${summary.percentage}% attendance`}>
                    <span className={summary.goalTone} style={{ width: `${barWidth}%` }} />
                    <i style={{ left: "75%" }} title="75% minimum target" />
                  </div>
                  <div className="subject-detail-foot">
                    <small className={`subject-goal-note ${summary.goalTone}`}>{summary.goalHint}</small>
                    <div className="subject-detail-actions">
                      {summary.sessions.length > 0 && (
                        <button
                          type="button"
                          className="subject-mini-btn"
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedSubjectId(isExpanded ? null : summary.subject_id)
                          }
                        >
                          {isExpanded ? (
                            <>
                              Hide sessions <ChevronUp size={12} />
                            </>
                          ) : (
                            <>
                              Sessions ({summary.sessions.length}) <ChevronDown size={12} />
                            </>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        className="subject-mini-btn primary"
                        onClick={() => onInspectSubject(summary.subject_id)}
                      >
                        Full log <ChevronRight size={12} />
                      </button>
                    </div>
                  </div>
                  {isExpanded && recentSessions.length > 0 && (
                    <div className="subject-inline-sessions">
                      {recentSessions.map((sessionRow) => {
                        const dateLabel = formatSessionDate(sessionRow.session_date)
                        const timeMeta = sessionRow.marked_at
                          ? `Marked ${sessionRow.marked_at}`
                          : sessionRow.started_at
                            ? `Class ${sessionRow.started_at}`
                            : "Not marked"
                        return (
                          <div
                            className="subject-inline-row"
                            key={`${sessionRow.session_id}-${sessionRow.session_date}-${sessionRow.marked_at ?? ""}`}
                          >
                            <div className="subject-inline-meta">
                              <strong>{dateLabel}</strong>
                              <small>
                                {timeMeta}
                                {sessionRow.room_no ? ` · ${sessionRow.room_no}` : ""}
                                {sessionRow.lab_batch ? ` · ${sessionRow.lab_batch}` : ""}
                              </small>
                            </div>
                            <div className="subject-inline-badges">
                              {sessionRow.ble_verified && (
                                <span className="ble-mini-badge">
                                  <Bluetooth size={9} /> BLE
                                </span>
                              )}
                              <StatusPill status={sessionRow.status} />
                            </div>
                          </div>
                        )
                      })}
                      {summary.sessions.length > recentSessions.length && (
                        <button
                          type="button"
                          className="subject-more-link"
                          onClick={() => onInspectSubject(summary.subject_id)}
                        >
                          View all {summary.sessions.length} sessions in History →
                        </button>
                      )}
                      {summary.sessions.length < summary.total && (
                        <small className="subject-history-truncation">
                          Showing latest {summary.sessions.length} of {summary.total} sessions
                        </small>
                      )}
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        ) : (
          <p className="empty-state">Subject attendance breakdown will appear once subjects are loaded.</p>
        )}
      </section>

      {reminderVisible && (
        <aside className="reminder-card">
          <span className="reminder-icon">
            <CircleHelp size={16} />
          </span>
          <p>
            <strong>Every class counts.</strong>
            <br />
            {total === 0
              ? "Attendance target tracking begins after your first recorded class."
              : below75 && classesNeededFor75 > 0
                ? `Attend ${classesNeededFor75} more consecutive ${classesNeededFor75 === 1 ? "class" : "classes"} to reach the 75% target.`
                : 10 * attended < 9 * total && classesNeededFor90 > 0
                  ? `You need ${classesNeededFor90} more attended ${classesNeededFor90 === 1 ? "class" : "classes"} to reach a 90% goal.`
                  : "You are above 90% attendance — keep up the strong streak."}
          </p>
          <button onClick={() => setReminderVisible(false)} aria-label="Dismiss reminder">
            <X size={15} />
          </button>
        </aside>
      )}
    </>
  )
}

function buildSessionKey(
  session: Pick<
    ActiveSessionItem | SessionBleRequirements,
    "session_id" | "ble_required" | "ble_strict" | "ble_beacon_name" | "ble_service_uuid"
  > | null
): string {
  if (!session) return "none:0:0::"
  return `${session.session_id ?? "none"}:${session.ble_required ? "1" : "0"}:${session.ble_strict ? "1" : "0"}:${session.ble_beacon_name ?? ""}:${session.ble_service_uuid ?? ""}`
}

async function decodeQrFromImageFile(file: File, canvas: HTMLCanvasElement): Promise<string | null> {
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  if (!ctx) return null

  const scanDimension = (
    source: CanvasImageSource,
    srcWidth: number,
    srcHeight: number,
    maxDim: number
  ): string | null => {
    const scale = Math.max(srcWidth, srcHeight) > maxDim ? maxDim / Math.max(srcWidth, srcHeight) : 1
    const width = Math.max(1, Math.round(srcWidth * scale))
    const height = Math.max(1, Math.round(srcHeight * scale))
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    ctx.clearRect(0, 0, width, height)
    ctx.drawImage(source, 0, 0, width, height)
    const imageData = ctx.getImageData(0, 0, width, height)
    const code = jsQR(imageData.data, width, height, { inversionAttempts: "attemptBoth" })
    return code?.data.trim() || null
  }

  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file)
    try {
      const firstPass = scanDimension(bitmap, bitmap.width, bitmap.height, 1024)
      if (firstPass) return firstPass
      if (Math.max(bitmap.width, bitmap.height) > 1024) {
        const secondPass = scanDimension(bitmap, bitmap.width, bitmap.height, 1600)
        if (secondPass) return secondPass
      }
      return scanDimension(bitmap, bitmap.width, bitmap.height, 640)
    } finally {
      bitmap.close()
    }
  }

  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error("Could not read image"))
      el.src = objectUrl
    })
    const firstPass = scanDimension(img, img.naturalWidth, img.naturalHeight, 1024)
    if (firstPass) return firstPass
    if (Math.max(img.naturalWidth, img.naturalHeight) > 1024) {
      const secondPass = scanDimension(img, img.naturalWidth, img.naturalHeight, 1600)
      if (secondPass) return secondPass
    }
    return scanDimension(img, img.naturalWidth, img.naturalHeight, 640)
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

function Scanner({
  accessToken,
  demoMode,
  biometricEnrolled,
  activeSession,
  onPasskeyChanged,
  onAttendanceMarked,
  onSessionExpired,
}: {
  accessToken: string
  demoMode: boolean
  biometricEnrolled: boolean
  activeSession: ActiveSessionItem | null
  onPasskeyChanged: () => Promise<void>
  onAttendanceMarked: () => Promise<void>
  onSessionExpired: () => void
}) {
  const [scannedRequirements, setScannedRequirements] = useState<SessionBleRequirements | null>(null)
  const [requirementsLoading, setRequirementsLoading] = useState(false)
  const [photoDecoding, setPhotoDecoding] = useState(false)

  const effectiveSession = scannedRequirements ?? activeSession
  const bleRequired = Boolean(effectiveSession?.ble_required)
  const bleStrict = Boolean(effectiveSession?.ble_strict)
  const expectedBeaconName = effectiveSession?.ble_beacon_name ?? null
  const expectedServiceUuid = effectiveSession?.ble_service_uuid ?? null
  const sessionKey = buildSessionKey(effectiveSession)

  const [token, setToken] = useState(demoMode ? "DEMO-SESSION-001" : "")
  const [proximity, setProximity] = useState(!bleRequired)
  const [bleProof, setBleProof] = useState<BleProof | null>(null)
  const [bleBusy, setBleBusy] = useState(false)
  const [bleSupported, setBleSupported] = useState<boolean | null>(null)
  const [bleUnsupportedReason, setBleUnsupportedReason] = useState("")
  const [bleNotice, setBleNotice] = useState("")
  const [biometric, setBiometric] = useState(false)
  const [biometricProof, setBiometricProof] = useState<BiometricProof | null>(null)
  const [biometricBusy, setBiometricBusy] = useState<"enrolling" | "verifying" | null>(null)
  const [biometricNotice, setBiometricNotice] = useState("")
  const [platformBiometricReady, setPlatformBiometricReady] = useState<boolean | null>(null)
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<MarkResponse | null>(null)
  const [error, setError] = useState("")

  const [cameraActive, setCameraActive] = useState(false)
  const [cameraStatus, setCameraStatus] = useState<"idle" | "starting" | "scanning" | "error">("idle")
  const [cameraError, setCameraError] = useState("")
  const [scannedFlash, setScannedFlash] = useState(false)
  const [scanNotice, setScanNotice] = useState("")

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const photoInputRef = useRef<HTMLInputElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const rafRef = useRef<number | null>(null)
  const mountedRef = useRef(true)
  const requestIdRef = useRef(0)
  const requirementsReqIdRef = useRef(0)
  const flashTimeoutRef = useRef<number | null>(null)
  const lastScanAtRef = useRef(0)
  const tokenRef = useRef(token)
  const scannedRequirementsRef = useRef<SessionBleRequirements | null>(scannedRequirements)
  const requirementsLoadingRef = useRef(requirementsLoading)
  const proximityRef = useRef(proximity)
  const bleProofRef = useRef<BleProof | null>(bleProof)
  const biometricRef = useRef(biometric)
  const biometricProofRef = useRef<BiometricProof | null>(biometricProof)
  const prevSessionKeyRef = useRef(sessionKey)

  useEffect(() => {
    tokenRef.current = token
  }, [token])

  useEffect(() => {
    scannedRequirementsRef.current = scannedRequirements
  }, [scannedRequirements])

  useEffect(() => {
    requirementsLoadingRef.current = requirementsLoading
  }, [requirementsLoading])

  useEffect(() => {
    proximityRef.current = proximity
  }, [proximity])

  useEffect(() => {
    bleProofRef.current = bleProof
  }, [bleProof])

  useEffect(() => {
    biometricRef.current = biometric
  }, [biometric])

  useEffect(() => {
    biometricProofRef.current = biometricProof
  }, [biometricProof])

  useEffect(() => {
    setBleSupported(isWebBluetoothSupported())
  }, [])

  useEffect(() => {
    if (prevSessionKeyRef.current === sessionKey) return
    prevSessionKeyRef.current = sessionKey
    bleProofRef.current = null
    setBleProof(null)
    const nextProximity = !bleRequired
    proximityRef.current = nextProximity
    setProximity(nextProximity)
    setBleNotice("")
    setBleUnsupportedReason("")
  }, [sessionKey, bleRequired])

  useEffect(() => {
    if (demoMode) return
    let active = true
    void isPlatformBiometricAvailable().then((available) => {
      if (active && mountedRef.current) {
        setPlatformBiometricReady(available)
      }
    })
    return () => {
      active = false
    }
  }, [demoMode])

  const clearBiometricProof = useCallback(() => {
    biometricRef.current = false
    biometricProofRef.current = null
    setBiometric(false)
    setBiometricProof(null)
  }, [])

  const clearBleProof = useCallback(() => {
    bleProofRef.current = null
    setBleProof(null)
    const nextProximity = !bleRequired
    proximityRef.current = nextProximity
    setProximity(nextProximity)
    setBleNotice("")
    setBleUnsupportedReason("")
  }, [bleRequired])

  const readyToSubmit =
    Boolean(token.trim()) &&
    !requirementsLoading &&
    !scannedRequirements?.already_marked &&
    proximity &&
    biometric &&
    (demoMode || Boolean(biometricProof))

  const stopCamera = useCallback((nextStatus: "idle" | "error" = "idle") => {
    requestIdRef.current += 1
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop()
      }
      streamRef.current = null
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null
    }
    setCameraActive(false)
    setCameraStatus(nextStatus)
  }, [])

  const submitToken = useCallback(
    async (rawToken: string) => {
      const trimmed = rawToken.trim()
      if (!trimmed) return
      if (requirementsLoadingRef.current) return
      if (scannedRequirementsRef.current?.already_marked) {
        setScanNotice("")
        setResult({ status: 409, message: "Attendance already marked for this session" })
        return
      }
      if (!proximityRef.current) {
        setScanNotice("")
        setError("BLE classroom proximity is required before submitting.")
        return
      }
      if (!biometricRef.current || (!demoMode && !biometricProofRef.current)) {
        setScanNotice("")
        setError("Biometric confirmation is required before submitting.")
        return
      }
      setLoading(true)
      setResult(null)
      setError("")
      setBiometricNotice("")
      try {
        const response = await markAttendance(
          trimmed,
          accessToken,
          demoMode,
          biometricProofRef.current ?? undefined,
          bleProofRef.current ?? undefined
        )
        if (!mountedRef.current) return
        setScanNotice("")
        setResult(response)
        if (response.status === 200) {
          const nextReqs: SessionBleRequirements = scannedRequirementsRef.current
            ? { ...scannedRequirementsRef.current, already_marked: true }
            : {
                session_id: activeSession?.session_id ?? "",
                subject_id: activeSession?.subject_id ?? "",
                subject_name: activeSession?.subject_name ?? response.subject,
                room_no: activeSession?.room_no ?? "",
                lab_batch: activeSession?.lab_batch ?? null,
                ble_required: Boolean(activeSession?.ble_required),
                ble_strict: Boolean(activeSession?.ble_strict),
                ble_beacon_name: activeSession?.ble_beacon_name ?? null,
                ble_service_uuid: activeSession?.ble_service_uuid ?? null,
                already_marked: true,
              }
          scannedRequirementsRef.current = nextReqs
          setScannedRequirements(nextReqs)
          clearBiometricProof()
          clearBleProof()
          await onAttendanceMarked()
        } else if (response.status === 409) {
          if (scannedRequirementsRef.current) {
            const nextReqs = { ...scannedRequirementsRef.current, already_marked: true }
            scannedRequirementsRef.current = nextReqs
            setScannedRequirements(nextReqs)
          }
          clearBiometricProof()
        } else if (response.status === 403) {
          if (/ble|bluetooth|beacon|proximity/i.test(response.message)) {
            clearBleProof()
          }
          if (!demoMode || /biometric|fingerprint|enroll|passkey|challenge/i.test(response.message)) {
            clearBiometricProof()
            if (!demoMode && /enroll/i.test(response.message)) {
              await onPasskeyChanged()
            }
          }
        }
      } catch (caught) {
        if (!mountedRef.current) return
        if (caught instanceof ApiError && caught.status === 401) {
          onSessionExpired()
          return
        }
        setScanNotice("")
        setError(caught instanceof Error ? caught.message : "Unable to mark attendance")
      } finally {
        if (mountedRef.current) {
          setLoading(false)
        }
      }
    },
    [
      accessToken,
      activeSession,
      clearBiometricProof,
      clearBleProof,
      demoMode,
      onAttendanceMarked,
      onPasskeyChanged,
      onSessionExpired,
    ]
  )

  const handleDecodedToken = useCallback(
    async (decoded: string) => {
      const trimmed = decoded.trim()
      if (!trimmed) return

      tokenRef.current = trimmed
      setToken(trimmed)
      setError("")
      setResult(null)
      setCameraError("")
      setBleUnsupportedReason("")
      setBiometricNotice("")
      setScannedFlash(true)
      if (flashTimeoutRef.current !== null) {
        window.clearTimeout(flashTimeoutRef.current)
      }
      flashTimeoutRef.current = window.setTimeout(() => {
        if (mountedRef.current) {
          setScannedFlash(false)
        }
      }, 1600)

      if (demoMode) {
        requirementsReqIdRef.current += 1
        requirementsLoadingRef.current = false
        setRequirementsLoading(false)
        if (proximityRef.current && biometricRef.current) {
          setScanNotice("QR scanned — submitting attendance…")
          void submitToken(trimmed)
        } else if (!proximityRef.current) {
          setScanNotice(
            biometricRef.current
              ? "QR scanned — scan BLE classroom beacon below to verify automatically"
              : "QR scanned — scan BLE beacon and confirm biometrics to mark attendance"
          )
        } else {
          setScanNotice("QR scanned — confirm biometrics below to verify automatically")
        }
        return
      }

      const reqId = ++requirementsReqIdRef.current
      requirementsLoadingRef.current = true
      setRequirementsLoading(true)
      setScanNotice("QR scanned — checking session requirements…")
      try {
        const reqs = await fetchSessionRequirements(trimmed, accessToken, false)
        if (!mountedRef.current || reqId !== requirementsReqIdRef.current || tokenRef.current.trim() !== trimmed) {
          return
        }

        scannedRequirementsRef.current = reqs
        setScannedRequirements(reqs)

        const nextSessionKey = buildSessionKey(reqs)
        if (prevSessionKeyRef.current !== nextSessionKey) {
          prevSessionKeyRef.current = nextSessionKey
          bleProofRef.current = null
          setBleProof(null)
          const nextProximity = !reqs.ble_required
          proximityRef.current = nextProximity
          setProximity(nextProximity)
          setBleNotice("")
          setBleUnsupportedReason("")
        }

        if (reqs.already_marked) {
          setScanNotice("")
          setResult({ status: 409, message: "Attendance already marked for this session" })
          return
        }

        if (proximityRef.current && biometricRef.current && biometricProofRef.current) {
          setScanNotice("QR scanned — submitting attendance…")
          requirementsLoadingRef.current = false
          setRequirementsLoading(false)
          await submitToken(trimmed)
        } else if (!proximityRef.current) {
          setScanNotice(
            biometricRef.current
              ? "QR scanned — scan BLE classroom beacon below to verify automatically"
              : "QR scanned — scan BLE beacon and confirm biometrics to mark attendance"
          )
        } else {
          setScanNotice("QR scanned — confirm biometrics below to verify automatically")
        }
      } catch (caught) {
        if (!mountedRef.current || reqId !== requirementsReqIdRef.current || tokenRef.current.trim() !== trimmed) {
          return
        }
        if (caught instanceof ApiError && caught.status === 401) {
          onSessionExpired()
          return
        }
        scannedRequirementsRef.current = null
        setScannedRequirements(null)
        setScanNotice("")
        setError(caught instanceof Error ? caught.message : "Unable to verify QR session requirements.")
      } finally {
        if (mountedRef.current && reqId === requirementsReqIdRef.current) {
          requirementsLoadingRef.current = false
          setRequirementsLoading(false)
        }
      }
    },
    [accessToken, demoMode, onSessionExpired, submitToken]
  )

  const startCamera = useCallback(async () => {
    const requestId = ++requestIdRef.current
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop()
      }
      streamRef.current = null
    }

    setCameraError("")
    setScanNotice("")

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraActive(false)
      setCameraStatus("error")
      setCameraError(
        demoMode
          ? "Camera access requires HTTPS (or localhost). You can still select a demo scenario below."
          : "Camera access requires HTTPS (or localhost) to scan the classroom QR code."
      )
      return
    }

    setCameraStatus("starting")

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      })

      if (!mountedRef.current || requestId !== requestIdRef.current) {
        for (const track of stream.getTracks()) {
          track.stop()
        }
        return
      }

      const video = videoRef.current
      if (!video) {
        for (const track of stream.getTracks()) {
          track.stop()
        }
        setCameraActive(false)
        setCameraStatus("error")
        setCameraError("Camera preview could not be initialized. Tap Enable Camera to retry.")
        return
      }

      streamRef.current = stream
      video.srcObject = stream
      await video.play()

      if (!mountedRef.current || requestId !== requestIdRef.current) {
        for (const track of stream.getTracks()) {
          track.stop()
        }
        if (streamRef.current === stream) {
          streamRef.current = null
        }
        return
      }

      setCameraActive(true)
      setCameraStatus("scanning")
      lastScanAtRef.current = 0

      const scanFrame = () => {
        if (!mountedRef.current || requestId !== requestIdRef.current) {
          return
        }
        const activeVideo = videoRef.current
        const canvas = canvasRef.current
        if (!activeVideo || !canvas) {
          rafRef.current = window.requestAnimationFrame(scanFrame)
          return
        }

        const now = performance.now()
        if (
          now - lastScanAtRef.current >= 150 &&
          activeVideo.readyState >= activeVideo.HAVE_ENOUGH_DATA &&
          activeVideo.videoWidth > 0 &&
          activeVideo.videoHeight > 0
        ) {
          lastScanAtRef.current = now
          const srcWidth = activeVideo.videoWidth
          const srcHeight = activeVideo.videoHeight
          const scale = srcWidth > 640 ? 640 / srcWidth : 1
          const width = Math.max(1, Math.round(srcWidth * scale))
          const height = Math.max(1, Math.round(srcHeight * scale))
          if (canvas.width !== width) canvas.width = width
          if (canvas.height !== height) canvas.height = height
          const ctx = canvas.getContext("2d", { willReadFrequently: true })
          if (ctx) {
            ctx.drawImage(activeVideo, 0, 0, width, height)
            const imageData = ctx.getImageData(0, 0, width, height)
            const code = jsQR(imageData.data, width, height, { inversionAttempts: "attemptBoth" })
            const decoded = code?.data.trim()
            if (decoded) {
              stopCamera("idle")
              void handleDecodedToken(decoded)
              return
            }
          }
        }

        rafRef.current = window.requestAnimationFrame(scanFrame)
      }

      rafRef.current = window.requestAnimationFrame(scanFrame)
    } catch (caught) {
      if (!mountedRef.current || requestId !== requestIdRef.current) {
        return
      }
      stopCamera("error")
      const errName = caught instanceof DOMException || caught instanceof Error ? caught.name : ""
      if (errName === "NotAllowedError" || errName === "PermissionDeniedError") {
        setCameraError("Camera permission denied. Allow camera access in browser settings and tap Enable Camera.")
      } else if (errName === "NotFoundError" || errName === "DevicesNotFoundError") {
        setCameraError("No camera found on this device.")
      } else if (errName === "NotReadableError" || errName === "TrackStartError") {
        setCameraError("Camera is in use by another app. Close it and tap Enable Camera.")
      } else if (errName === "OverconstrainedError") {
        setCameraError("Rear camera unavailable. Tap Enable Camera to retry.")
      } else {
        setCameraError(
          caught instanceof Error && caught.message
            ? `${caught.message}. Tap Enable Camera to retry.`
            : "Unable to access camera. Tap Enable Camera to retry."
        )
      }
    }
  }, [demoMode, handleDecodedToken, stopCamera])

  const startCameraRef = useRef(startCamera)
  startCameraRef.current = startCamera
  const stopCameraRef = useRef(stopCamera)
  stopCameraRef.current = stopCamera

  useEffect(() => {
    mountedRef.current = true
    if (!demoMode) {
      void startCameraRef.current()
    }
    return () => {
      mountedRef.current = false
      if (flashTimeoutRef.current !== null) {
        window.clearTimeout(flashTimeoutRef.current)
        flashTimeoutRef.current = null
      }
      stopCameraRef.current("idle")
    }
  }, [demoMode])

  async function handleScanBleProximity() {
    if (bleBusy || loading) return
    setBleBusy(true)
    setError("")
    setBleNotice("")
    setBleUnsupportedReason("")
    try {
      const proof = await scanBleProximity({
        expectedName: expectedBeaconName,
        expectedServiceUuid,
        demoMode,
      })
      if (!mountedRef.current) return
      bleProofRef.current = proof
      proximityRef.current = true
      setBleProof(proof)
      setProximity(true)
      const rssiLabel = typeof proof.rssi === "number" ? ` (${proof.rssi} dBm)` : ""
      setBleNotice(`Verified BLE beacon: ${proof.device_name || "BLE Classroom Beacon"}${rssiLabel}`)

      const pendingToken = tokenRef.current.trim()
      if (
        pendingToken &&
        !requirementsLoadingRef.current &&
        !scannedRequirementsRef.current?.already_marked &&
        biometricRef.current &&
        (demoMode || biometricProofRef.current)
      ) {
        setBleBusy(false)
        await submitToken(pendingToken)
        return
      }
    } catch (caught) {
      if (!mountedRef.current) return
      const isUnsupported =
        caught instanceof BleUnsupportedError ||
        (typeof caught === "object" &&
          caught !== null &&
          "unsupported" in caught &&
          Boolean((caught as { unsupported?: unknown }).unsupported))

      if (isUnsupported) {
        if (!bleRequired) {
          const optionalProof: BleProof = { verified: false, supported: false }
          bleProofRef.current = optionalProof
          proximityRef.current = true
          setBleProof(optionalProof)
          setProximity(true)
          setBleNotice("Web Bluetooth unavailable on this browser — optional for this session.")

          const pendingToken = tokenRef.current.trim()
          if (
            pendingToken &&
            !requirementsLoadingRef.current &&
            !scannedRequirementsRef.current?.already_marked &&
            biometricRef.current &&
            (demoMode || biometricProofRef.current)
          ) {
            setBleBusy(false)
            await submitToken(pendingToken)
          }
          return
        }

        bleProofRef.current = null
        proximityRef.current = false
        setBleProof(null)
        setProximity(false)

        if (bleStrict) {
          const strictMessage =
            "This session requires Strict BLE verification (use Android Chrome or Desktop Chrome with Bluetooth enabled)."
          setBleUnsupportedReason(strictMessage)
          setError(strictMessage)
        } else {
          setBleUnsupportedReason(
            caught instanceof Error
              ? caught.message
              : "Web Bluetooth is not supported in this browser (such as iOS Safari)."
          )
        }
        return
      }

      if (bleRequired) {
        bleProofRef.current = null
        proximityRef.current = false
        setBleProof(null)
        setProximity(false)
      }
      setError(caught instanceof Error ? caught.message : "Bluetooth beacon scan failed.")
    } finally {
      if (mountedRef.current) {
        setBleBusy(false)
      }
    }
  }

  function handleUseBleFallback() {
    if (bleBusy || loading || bleStrict) return
    const fallbackProof: BleProof = { verified: false, supported: false }
    bleProofRef.current = fallbackProof
    proximityRef.current = true
    setBleProof(fallbackProof)
    setProximity(true)
    setError("")
    setBleUnsupportedReason("")
    setBleNotice("Web Bluetooth unavailable on this browser — using fallback")

    const pendingToken = tokenRef.current.trim()
    if (
      pendingToken &&
      !requirementsLoadingRef.current &&
      !scannedRequirementsRef.current?.already_marked &&
      biometricRef.current &&
      (demoMode || biometricProofRef.current)
    ) {
      void submitToken(pendingToken)
    }
  }

  async function handleEnrollFingerprint() {
    if (biometricBusy || loading) return
    setBiometricBusy("enrolling")
    setError("")
    setBiometricNotice("")
    try {
      const res = await enrollBiometricPasskey(accessToken, demoMode)
      if (!mountedRef.current) return
      await onPasskeyChanged()
      if (!mountedRef.current) return

      const pendingToken = tokenRef.current.trim()
      if (
        pendingToken &&
        !requirementsLoadingRef.current &&
        !scannedRequirementsRef.current?.already_marked &&
        proximityRef.current
      ) {
        setBiometricBusy("verifying")
        try {
          const proof = await requestBiometricAssertion(accessToken, demoMode)
          if (!mountedRef.current) return
          biometricProofRef.current = proof
          biometricRef.current = true
          setBiometricProof(proof)
          setBiometric(true)
          setBiometricBusy(null)
          await submitToken(pendingToken)
          return
        } catch (assertCaught) {
          if (!mountedRef.current) return
          if (assertCaught instanceof ApiError && assertCaught.status === 401) {
            onSessionExpired()
            return
          }
          clearBiometricProof()
          setBiometricNotice(
            res.device_label
              ? `Fingerprint enrolled (${res.device_label}). Tap Confirm with biometrics to mark attendance.`
              : "Device fingerprint enrolled. Tap Confirm with biometrics to mark attendance."
          )
          return
        }
      }

      setBiometricNotice(
        res.device_label
          ? `Fingerprint enrolled (${res.device_label}). Ready for automatic biometric check-in.`
          : "Device fingerprint enrolled. Ready for automatic biometric check-in."
      )
    } catch (caught) {
      if (!mountedRef.current) return
      if (caught instanceof ApiError && caught.status === 401) {
        onSessionExpired()
        return
      }
      if (caught instanceof ApiError && caught.status === 409) {
        try {
          await onPasskeyChanged()
        } catch (refreshCaught) {
          if (!mountedRef.current) return
          if (refreshCaught instanceof ApiError && refreshCaught.status === 401) {
            onSessionExpired()
            return
          }
        }
        if (!mountedRef.current) return
      }
      setError(caught instanceof Error ? caught.message : "Unable to enroll device fingerprint.")
    } finally {
      if (mountedRef.current) {
        setBiometricBusy(null)
      }
    }
  }

  async function handleConfirmBiometric() {
    if (biometricBusy || loading) return
    if (!demoMode && !biometricEnrolled) {
      await handleEnrollFingerprint()
      return
    }
    setBiometricBusy("verifying")
    setError("")
    setBiometricNotice("")
    try {
      const proof = await requestBiometricAssertion(accessToken, demoMode)
      if (!mountedRef.current) return
      biometricProofRef.current = proof
      biometricRef.current = true
      setBiometricProof(proof)
      setBiometric(true)
      setBiometricBusy(null)

      const pendingToken = tokenRef.current.trim()
      if (
        pendingToken &&
        !requirementsLoadingRef.current &&
        !scannedRequirementsRef.current?.already_marked &&
        proximityRef.current
      ) {
        await submitToken(pendingToken)
      } else if (scannedRequirementsRef.current?.already_marked) {
        setResult({ status: 409, message: "Attendance already marked for this session" })
      } else if (!pendingToken) {
        setBiometricNotice("Biometric verified — scan a QR code or enter a token to submit.")
      } else {
        setBiometricNotice("Biometric verified — scan the BLE classroom beacon below to verify automatically.")
      }
    } catch (caught) {
      if (!mountedRef.current) return
      if (caught instanceof ApiError && caught.status === 401) {
        onSessionExpired()
        return
      }
      clearBiometricProof()
      if (caught instanceof ApiError && caught.status === 400) {
        try {
          await onPasskeyChanged()
        } catch (refreshCaught) {
          if (!mountedRef.current) return
          if (refreshCaught instanceof ApiError && refreshCaught.status === 401) {
            onSessionExpired()
            return
          }
        }
        if (!mountedRef.current) return
      }
      setError(caught instanceof Error ? caught.message : "Biometric confirmation failed.")
    } finally {
      if (mountedRef.current) {
        setBiometricBusy(null)
      }
    }
  }

  async function handlePhotoUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file || photoDecoding || loading || requirementsLoading) return

    const canvas = canvasRef.current
    if (!canvas) {
      setError("QR photo decoder is not ready. Please try again.")
      return
    }

    setPhotoDecoding(true)
    setError("")
    setResult(null)
    setCameraError("")
    setScanNotice("Decoding QR from photo…")
    try {
      const decoded = await decodeQrFromImageFile(file, canvas)
      if (!mountedRef.current) return
      if (!decoded) {
        setScanNotice("")
        setError("No QR code found in that photo. Make sure the classroom QR code is clear and well-lit, then try again.")
        return
      }
      stopCamera("idle")
      await handleDecodedToken(decoded)
    } catch {
      if (!mountedRef.current) return
      setScanNotice("")
      setError("Could not read that image file. Please take another photo of the QR code.")
    } finally {
      if (mountedRef.current) {
        setPhotoDecoding(false)
      }
    }
  }

  async function submit() {
    await submitToken(token)
  }

  const frameLabel = cameraActive
    ? "LIVE CAMERA · SCANNING QR"
    : cameraStatus === "starting"
      ? "STARTING REAR CAMERA…"
      : cameraStatus === "error"
        ? demoMode
          ? "CAMERA UNAVAILABLE · USE DEMO BELOW"
          : "CAMERA UNAVAILABLE · ENABLE CAMERA"
        : demoMode
          ? "CAMERA PREVIEW · SIMULATED"
          : token.trim()
            ? "QR CODE CAPTURED"
            : "TAP ENABLE CAMERA TO SCAN QR"

  return (
    <div className="page-view">
      <SectionHeading number="01" title="Classroom Check-In" />
      <p className="page-description">
        {demoMode
          ? "Scan the classroom QR or choose a demo scenario below."
          : "Point your rear camera at the classroom QR code, then confirm biometrics."}
      </p>
      <div
        className={`scanner-frame${cameraActive ? " is-scanning" : ""}${scannedFlash ? " is-scanned" : ""}`}
      >
        <video
          ref={videoRef}
          className={`scanner-video${cameraActive ? " active" : ""}`}
          playsInline
          muted
          autoPlay
        />
        <canvas ref={canvasRef} className="sr-only" aria-hidden="true" />
        <div className="scan-corners">
          <span />
          <span />
          <span />
          <span />
        </div>
        <ScanLine className="scan-beam" size={20} />
        {!cameraActive && (
          <div className="scanner-prompt">
            <QrCode size={24} />
            <strong>
              {cameraStatus === "starting"
                ? "Starting camera…"
                : scannedFlash
                  ? "QR code captured"
                  : "Camera ready"}
            </strong>
            <span>
              {cameraStatus === "starting"
                ? "Allow camera access when prompted"
                : "Position QR inside the frame"}
            </span>
          </div>
        )}
        <span className="simulator-label">{frameLabel}</span>
      </div>

      <div className="scanner-actions">
        <div className="scanner-action-group">
          {cameraActive || cameraStatus === "starting" ? (
            <button type="button" className="camera-toggle-btn active" onClick={() => stopCamera("idle")}>
              <CameraOff size={14} />
              Stop Camera
            </button>
          ) : (
            <button
              type="button"
              className="camera-toggle-btn"
              onClick={() => {
                void startCamera()
              }}
            >
              <Camera size={14} />
              Enable Camera
            </button>
          )}
          <button
            type="button"
            className="camera-toggle-btn"
            onClick={() => {
              photoInputRef.current?.click()
            }}
            disabled={photoDecoding || loading || requirementsLoading}
          >
            <ImageUp size={14} />
            {photoDecoding ? "Decoding…" : "Scan from Photo"}
          </button>
          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            className="sr-only"
            aria-label="Upload or take a photo of the classroom QR code"
            onChange={(event) => {
              void handlePhotoUpload(event)
            }}
          />
        </div>
        <span className={`camera-status-pill ${cameraStatus}`}>
          {cameraStatus === "scanning"
            ? "Rear camera active"
            : cameraStatus === "starting"
              ? "Requesting access"
              : cameraStatus === "error"
                ? "Fallback mode"
                : demoMode
                  ? "Demo preview"
                  : "Camera paused"}
        </span>
      </div>

      {scanNotice && (
        <div className="scan-notice" role="status">
          <Check size={15} />
          <span>{scanNotice}</span>
        </div>
      )}

      {cameraError && (
        <div className="camera-error" role="status">
          <CircleHelp size={15} />
          <span>{cameraError}</span>
        </div>
      )}

      {demoMode ? (
        <>
          <label className="field-label session-label" htmlFor="session-token">
            DEMO SCENARIO <span>DEMO</span>
          </label>
          <form
            className="token-row"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            <input
              className="text-input"
              id="session-token"
              type="text"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="Select a demo scenario below"
            />
            <button
              className="verify-button"
              type="submit"
              disabled={loading || !readyToSubmit}
              title={
                !proximity
                  ? "BLE proximity required before submit"
                  : !biometric
                    ? "Biometric confirmation required before submit"
                    : undefined
              }
            >
              {loading ? "Checking…" : "Verify"}
            </button>
          </form>
        </>
      ) : token.trim() ? (
        <div className="scanner-actions">
          <span className="camera-status-pill scanning">
            {requirementsLoading
              ? "Checking session…"
              : scannedRequirements?.already_marked
                ? `${scannedRequirements.subject_id || "Session"} · already marked`
                : scannedRequirements
                  ? `${scannedRequirements.subject_id || "QR"} · ready to verify`
                  : "QR captured · ready to verify"}
          </span>
          <button
            type="button"
            className="camera-toggle-btn"
            onClick={() => {
              requirementsReqIdRef.current += 1
              tokenRef.current = ""
              setToken("")
              scannedRequirementsRef.current = null
              setScannedRequirements(null)
              requirementsLoadingRef.current = false
              setRequirementsLoading(false)
              setScanNotice("")
              setScannedFlash(false)
              setBiometricNotice("")
              setResult(null)
              setError("")
              void startCamera()
            }}
          >
            <QrCode size={14} />
            Scan Again
          </button>
          {readyToSubmit && !loading && (
            <button
              type="button"
              className="verify-button"
              onClick={() => {
                void submit()
              }}
            >
              Submit
            </button>
          )}
        </div>
      ) : null}

      {!demoMode && !biometricEnrolled && (
        <section className="enroll-banner" aria-label="Device fingerprint enrollment">
          <div className="enroll-banner-head">
            <span className="enroll-banner-icon">
              <Fingerprint size={17} />
            </span>
            <div className="enroll-banner-copy">
              <strong>Enroll Device Fingerprint</strong>
              <small>
                Register your phone&apos;s fingerprint or Face ID once before marking attendance.
              </small>
            </div>
          </div>
          {platformBiometricReady === false && (
            <small className="enroll-banner-hint">
              Requires HTTPS (or localhost) and a screen lock / biometric sensor enabled on this device.
            </small>
          )}
          <button
            type="button"
            className="enroll-banner-btn"
            onClick={() => {
              void handleEnrollFingerprint()
            }}
            disabled={biometricBusy !== null || loading}
          >
            <Fingerprint size={15} />
            {biometricBusy === "enrolling" ? "Enrolling fingerprint…" : "Enroll Device Fingerprint"}
            <ChevronRight size={14} />
          </button>
        </section>
      )}

      {bleNotice && (
        <div className="scan-notice" role="status">
          <Check size={15} />
          <span>{bleNotice}</span>
        </div>
      )}

      {biometricNotice && (
        <div className="scan-notice" role="status">
          <Check size={15} />
          <span>{biometricNotice}</span>
        </div>
      )}

      <section className="device-checks">
        <h3>
          Device readiness <span>{demoMode ? "DEMO" : "DEVICE"}</span>
        </h3>
        <button
          className="device-row"
          type="button"
          onClick={() => {
            void handleScanBleProximity()
          }}
          disabled={bleBusy || loading}
        >
          <span
            className={`device-icon ${
              bleProof?.verified
                ? "ready"
                : bleProof && !bleProof.supported
                  ? "pending"
                  : proximity
                    ? "ready"
                    : bleRequired
                      ? "not-ready"
                      : "pending"
            }`}
          >
            {bleProof?.verified ? <Check size={15} /> : <Bluetooth size={15} />}
          </span>
          <span>
            <strong>BLE Classroom Proximity</strong>
            <small>
              {bleBusy
                ? "Scanning for classroom BLE beacon…"
                : bleProof?.verified
                  ? `${bleProof.device_name || "BLE Classroom Beacon"}${
                      typeof bleProof.rssi === "number" ? ` · ${bleProof.rssi} dBm` : ""
                    }`
                  : bleProof && !bleProof.supported
                    ? "Web Bluetooth unavailable on this browser — using fallback"
                    : bleRequired
                      ? expectedBeaconName
                        ? `Required · Tap to scan "${expectedBeaconName}"`
                        : "Required · Tap to scan classroom beacon"
                      : "Optional for this session · Tap to scan BLE"}
            </small>
          </span>
          <span
            className={`device-pill ${
              bleProof?.verified
                ? "ready"
                : bleProof && !bleProof.supported
                  ? "pending"
                  : proximity
                    ? "ready"
                    : "not-ready"
            }`}
          >
            {bleBusy
              ? "Scanning…"
              : bleProof?.verified
                ? typeof bleProof.rssi === "number"
                  ? `${bleProof.rssi} dBm`
                  : "Verified"
                : bleProof && !bleProof.supported
                  ? "Fallback"
                  : proximity
                    ? "Ready"
                    : "Scan BLE"}
          </span>
        </button>
        <button
          className="device-row"
          type="button"
          onClick={() => {
            void handleConfirmBiometric()
          }}
          disabled={biometricBusy !== null || loading}
        >
          <span
            className={`device-icon ${
              biometric ? "ready" : !demoMode && !biometricEnrolled ? "not-ready" : "pending"
            }`}
          >
            {biometric ? <Check size={15} /> : <Fingerprint size={15} />}
          </span>
          <span>
            <strong>Biometric Confirmation</strong>
            <small>
              {biometricBusy === "enrolling"
                ? "Waiting for fingerprint enrollment…"
                : biometricBusy === "verifying"
                  ? "Waiting for OS fingerprint prompt…"
                  : biometric
                    ? "Fingerprint verified for this check-in"
                    : !demoMode && !biometricEnrolled
                      ? "Enroll your device fingerprint first"
                      : "Required before submit"}
            </small>
          </span>
          <span
            className={`device-pill ${
              biometric ? "ready" : !demoMode && !biometricEnrolled ? "not-ready" : "pending"
            }`}
          >
            {biometric ? "Confirmed" : !demoMode && !biometricEnrolled ? "Enroll" : "Confirm"}
          </span>
        </button>
      </section>

      {bleRequired && !bleProof?.verified && !bleStrict && ((!demoMode && bleSupported === false) || bleUnsupportedReason) && !proximity && (
        <section className="ble-fallback-card" aria-label="Web Bluetooth fallback">
          <p>
            <strong>Web Bluetooth unavailable on this browser</strong>
            <span>
              {bleUnsupportedReason || "Web Bluetooth is not supported in this browser (such as iOS Safari)."}
            </span>
          </p>
          <button
            type="button"
            className="ble-fallback-btn"
            onClick={handleUseBleFallback}
            disabled={bleBusy || loading}
          >
            Continue without BLE (iOS fallback)
            <ChevronRight size={14} />
          </button>
        </section>
      )}

      {bleRequired && bleStrict && bleSupported === false && !demoMode && (
        <div className="camera-error" role="alert">
          <Bluetooth size={15} />
          <span>
            This session requires Strict BLE verification (use Android Chrome or Desktop Chrome with Bluetooth enabled).
          </span>
        </div>
      )}

      <button
        className={`ble-scan-action${bleProof?.verified ? " confirmed" : ""}`}
        type="button"
        onClick={() => {
          void handleScanBleProximity()
        }}
        disabled={bleBusy || loading}
      >
        <Bluetooth size={17} />
        {bleBusy
          ? "Scanning BLE beacon…"
          : bleProof?.verified
            ? `BLE verified · ${bleProof.device_name || "Beacon"}${
                typeof bleProof.rssi === "number" ? ` (${bleProof.rssi} dBm)` : ""
              }`
            : "Scan BLE Beacon"}
        <ChevronRight size={15} />
      </button>

      <button
        className={`biometric-action${biometric ? " confirmed" : ""}`}
        type="button"
        onClick={() => {
          void handleConfirmBiometric()
        }}
        disabled={biometricBusy !== null || loading || (!demoMode && !biometricEnrolled)}
      >
        <Fingerprint size={17} />
        {biometricBusy === "verifying"
          ? "Confirming with biometrics…"
          : biometric
            ? "Biometric confirmed"
            : !demoMode && !biometricEnrolled
              ? "Enroll fingerprint above to confirm"
              : "Confirm with biometrics"}
        <ChevronRight size={15} />
      </button>

      {result && (
        <div
          className={`result-card ${result.status === 200 ? "success" : result.status === 409 ? "conflict" : "error"}`}
          role="status"
        >
          <span className="result-icon">
            {result.status === 200 ? <Check size={17} /> : result.status === 409 ? <CircleHelp size={17} /> : <X size={17} />}
          </span>
          <div>
            <strong>{result.message}</strong>
            {result.status === 200 && (
              <p>
                {result.subject}
                {result.marked_at ? ` · Marked at ${result.marked_at}` : ""}
              </p>
            )}
          </div>
          <button type="button" onClick={() => setResult(null)} aria-label="Dismiss result">
            <X size={14} />
          </button>
        </div>
      )}

      {error && (
        <div className="result-card error" role="alert">
          <span className="result-icon">
            <X size={17} />
          </span>
          <div>
            <strong>Check-in error</strong>
            <p>{error}</p>
          </div>
          <button type="button" onClick={() => setError("")} aria-label="Dismiss error">
            <X size={14} />
          </button>
        </div>
      )}

      {demoMode && (
        <div className="demo-examples">
          <strong>Try a demo result</strong>
          <div>
            {[
              ["Success", "DEMO-SESSION-001"],
              ["Already marked", "ALREADY-MARKED"],
              ["Closed", "CLOSED-SESSION"],
              ["Batch mismatch", "WRONG-BATCH"],
            ].map(([label, value]) => (
              <button type="button" key={value} onClick={() => setToken(value)}>
                {label}
              </button>
            ))}
          </div>
          <small>Any other token returns an invalid session response.</small>
        </div>
      )}
    </div>
  )
}

function History({
  subjects,
  history,
  selectedSubject,
  onSelectSubject,
}: {
  subjects: SubjectItem[]
  history: HistoryItem[]
  selectedSubject: string
  onSelectSubject: (subjectId: string) => void
}) {
  const [status, setStatus] = useState<"All" | AttendanceStatus>("All")

  const subjectSummaries = useMemo(
    () => buildSubjectAttendanceSummaries(subjects, history),
    [subjects, history]
  )

  const trimmedSelected = selectedSubject.trim()
  const activeSubjectFilter =
    trimmedSelected &&
    trimmedSelected !== "All subjects" &&
    subjectSummaries.some((item) => item.subject_id === trimmedSelected)
      ? trimmedSelected
      : "All subjects"

  const selectedSummary = useMemo(
    () => subjectSummaries.find((item) => item.subject_id === activeSubjectFilter) ?? null,
    [subjectSummaries, activeSubjectFilter]
  )

  const rows = useMemo(
    () =>
      history.filter(
        (row) =>
          (status === "All" || row.status === status) &&
          (activeSubjectFilter === "All subjects" || row.subject_id.trim() === activeSubjectFilter)
      ),
    [history, status, activeSubjectFilter]
  )

  const groups = rows.reduce<Record<string, HistoryItem[]>>((all, row) => {
    ;(all[row.session_date] ??= []).push(row)
    return all
  }, {})

  return (
    <div className="page-view">
      <SectionHeading number="01" title="Attendance History" />
      <p className="page-description">Subject-wise summary and session-by-session check-in records.</p>

      {subjectSummaries.length > 0 && (
        <div className="history-subject-strip" role="group" aria-label="Filter attendance by subject">
          <button
            type="button"
            className={`history-subject-chip ${activeSubjectFilter === "All subjects" ? "is-active" : ""}`}
            onClick={() => onSelectSubject("All subjects")}
          >
            <div className="history-chip-head">
              <strong>All</strong>
              <span>{history.length}</span>
            </div>
            <small>All subjects</small>
          </button>
          {subjectSummaries.map((item) => (
            <button
              type="button"
              key={item.subject_id}
              className={`history-subject-chip ${activeSubjectFilter === item.subject_id ? "is-active" : ""}`}
              onClick={() => onSelectSubject(item.subject_id)}
            >
              <div className="history-chip-head">
                <strong>{item.subject_id}</strong>
                <span className={item.goalTone}>{item.total > 0 ? `${item.percentage}%` : "—"}</span>
              </div>
              <small>{item.attended}/{item.total} present</small>
            </button>
          ))}
        </div>
      )}

      {selectedSummary && (
        <section className="history-subject-summary" aria-label={`${selectedSummary.subject_name} summary`}>
          <div className="subject-detail-top">
            <div className="subject-detail-badges">
              <span className="subject-code">{selectedSummary.subject_id}</span>
              <strong style={{ fontSize: "12px" }}>{selectedSummary.subject_name}</strong>
            </div>
            <span className={`subject-pct-pill ${selectedSummary.goalTone}`}>
              {selectedSummary.total > 0 ? `${selectedSummary.percentage}%` : "—"}
            </span>
          </div>
          <div className="subject-metrics-row">
            <span>
              <strong>{selectedSummary.attended}</strong> Present
            </span>
            <span>
              <strong>{selectedSummary.missed}</strong> Missed
            </span>
            <span>
              <strong>{selectedSummary.total}</strong> Total
            </span>
          </div>
          <div className="subject-progress-track">
            <span
              className={selectedSummary.goalTone}
              style={{ width: `${Math.min(100, Math.max(0, selectedSummary.percentage))}%` }}
            />
            <i style={{ left: "75%" }} />
          </div>
          <small className={`subject-goal-note ${selectedSummary.goalTone}`}>{selectedSummary.goalHint}</small>
          {selectedSummary.sessions.length < selectedSummary.total && (
            <small className="subject-history-truncation">
              Showing latest {selectedSummary.sessions.length} of {selectedSummary.total} sessions
            </small>
          )}
        </section>
      )}

      <div className="history-filter">
        <label className="sr-only" htmlFor="subject-filter">
          Filter by subject
        </label>
        <select
          id="subject-filter"
          value={activeSubjectFilter}
          onChange={(event) => onSelectSubject(event.target.value)}
        >
          <option value="All subjects">All subjects</option>
          {subjectSummaries.map((item) => (
            <option key={item.subject_id} value={item.subject_id}>
              {item.subject_id} · {item.subject_name} ({item.attended}/{item.total})
            </option>
          ))}
        </select>
        <ChevronDown size={14} />
      </div>
      <div className="filter-pills">
        {(["All", "PRESENT", "ABSENT"] as const).map((item) => (
          <button
            type="button"
            key={item}
            className={status === item ? "selected" : ""}
            onClick={() => setStatus(item)}
          >
            {item === "All" ? "All status" : item}
          </button>
        ))}
      </div>
      {Object.entries(groups).map(([date, records]) => {
        const groupLabel = formatSessionDate(date)
        return (
          <section className="history-group" key={date}>
            <h3>{groupLabel}</h3>
            {records.map((row) => {
              const rowDate = formatSessionDate(row.session_date)
              const hasMarkedAt = Boolean(
                row.marked_at && row.marked_at.trim() && row.marked_at.trim() !== "—"
              )
              const markText = hasMarkedAt
                ? `Marked ${row.marked_at}`
                : row.status === "ABSENT"
                  ? "Not marked"
                  : "—"

              return (
                <article
                  className="history-row"
                  key={`${row.session_id}-${row.subject_id}-${row.marked_at ?? ""}`}
                >
                  <span className={`history-symbol ${row.status.toLowerCase()}`}>
                    {row.status === "PRESENT" ? <BookOpen size={17} /> : <X size={17} />}
                  </span>
                  <span className="history-info">
                    <strong>{row.subject_name}</strong>
                    <small>
                      {row.subject_id} · {rowDate} · {markText}
                      {row.room_no ? ` · ${row.room_no}` : ""}
                      {row.lab_batch ? ` · ${row.lab_batch}` : ""}
                    </small>
                  </span>
                  <div className="subject-inline-badges">
                    {row.ble_verified && (
                      <span className="ble-mini-badge">
                        <Bluetooth size={9} /> BLE
                      </span>
                    )}
                    <StatusPill status={row.status} />
                  </div>
                </article>
              )
            })}
          </section>
        )
      })}
      {!rows.length && <p className="empty-state">No attendance records found for these filters.</p>}
    </div>
  )
}

function Profile({
  student,
  accessToken,
  demoMode,
  onPasskeyChanged,
  onTokenRotated,
  onSessionExpired,
  onSignOut,
}: {
  student: StudentProfile
  accessToken: string
  demoMode: boolean
  onPasskeyChanged: () => Promise<void>
  onTokenRotated: (nextToken: string) => void
  onSessionExpired: () => void
  onSignOut: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState("")
  const [error, setError] = useState("")
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [currentPassword, setCurrentPassword] = useState("")
  const [newPassword, setNewPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [passwordBusy, setPasswordBusy] = useState(false)
  const [passwordNotice, setPasswordNotice] = useState("")
  const [passwordError, setPasswordError] = useState("")
  const classLabel = [student.branch, student.section].filter(Boolean).join("-")
  const passkeys: StudentPasskey[] = student.passkeys ?? []
  const biometricEnrolled = Boolean(student.biometric_enrolled || passkeys.length > 0)

  async function handleEnroll() {
    if (busy) return
    setBusy(true)
    setNotice("")
    setError("")
    try {
      const response = await enrollBiometricPasskey(accessToken, demoMode)
      await onPasskeyChanged()
      setNotice(response.message || "Biometric fingerprint enrolled.")
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        onSessionExpired()
        return
      }
      if (caught instanceof ApiError && caught.status === 409) {
        try {
          await onPasskeyChanged()
        } catch (refreshCaught) {
          if (refreshCaught instanceof ApiError && refreshCaught.status === 401) {
            onSessionExpired()
            return
          }
        }
      }
      setError(caught instanceof Error ? caught.message : "Unable to enroll device fingerprint.")
    } finally {
      setBusy(false)
    }
  }

  async function handleChangePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (passwordBusy) return
    setPasswordNotice("")
    setPasswordError("")

    if (!currentPassword) {
      setPasswordError("Enter your current password.")
      return
    }
    if (newPassword.length < 8) {
      setPasswordError("New password must be at least 8 characters.")
      return
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("New password and confirmation do not match.")
      return
    }
    if (newPassword === currentPassword) {
      setPasswordError("New password must be different from your current password.")
      return
    }

    setPasswordBusy(true)
    try {
      const response = await changeStudentPassword(currentPassword, newPassword, accessToken, demoMode)
      if (response.access_token) {
        onTokenRotated(response.access_token)
      }
      setCurrentPassword("")
      setNewPassword("")
      setConfirmPassword("")
      setPasswordNotice(response.message)
    } catch (caught) {
      if (
        caught instanceof ApiError &&
        caught.status === 401 &&
        !/current\s*password|incorrect|invalid password/i.test(caught.message)
      ) {
        onSessionExpired()
        return
      }
      setPasswordError(caught instanceof Error ? caught.message : "Unable to update password.")
    } finally {
      setPasswordBusy(false)
    }
  }

  return (
    <div className="page-view">
      <SectionHeading number="01" title="Student Profile" />
      <p className="page-description">Your campus identity, at a glance.</p>
      <section className="student-pass">
        <div className="pass-top">
          <span>
            <Activity size={16} /> SMART PRESENCE
          </span>
          <small>STUDENT PASS</small>
        </div>
        <div className="pass-name">
          <span className="pass-avatar">{getInitials(student.student_name)}</span>
          <div>
            <strong>{student.student_name}</strong>
            <small>
              CLASS {student.class_id}
              {classLabel ? ` · ${classLabel}` : ""}
            </small>
          </div>
        </div>
        <div className="pass-divider" />
        <div className="pass-details">
          <div>
            <small>ENROLLMENT NO.</small>
            <strong>{student.enrollment_no}</strong>
          </div>
          <div>
            <small>ROLL NO.</small>
            <strong>{student.roll_no}</strong>
          </div>
          <div>
            <small>BRANCH / SECTION</small>
            <strong>
              {student.branch} / {student.section}
            </strong>
          </div>
          {student.lab_batch && (
            <div>
              <small>LAB BATCH</small>
              <strong>{student.lab_batch}</strong>
            </div>
          )}
        </div>
      </section>
      <section className="passkey-card" aria-label="Device fingerprint passkey">
        <div className="passkey-head">
          <div className="profile-setting-icon">
            <Fingerprint size={18} />
          </div>
          <div className="profile-setting-copy">
            <strong>Device Fingerprint Passkey</strong>
            <small>Confirm identity via WebAuthn biometrics</small>
          </div>
          <span className={`device-pill ${biometricEnrolled ? "ready" : "pending"}`}>
            {biometricEnrolled ? (
              <>
                <LockKeyhole size={10} /> Device Bound
              </>
            ) : (
              "Not enrolled"
            )}
          </span>
        </div>

        {biometricEnrolled ? (
          <>
            {passkeys.length > 0 ? (
              <ul className="passkey-list">
                {passkeys.map((passkey) => (
                  <li className="passkey-item" key={passkey.passkey_id}>
                    <div className="passkey-item-info">
                      <strong>{passkey.device_label || "Registered Device"}</strong>
                      <small>
                        {passkey.created_at ? `Bound ${formatPasskeyDate(passkey.created_at)}` : "Active passkey"}
                        {passkey.rp_id ? ` · ${passkey.rp_id}` : ""}
                      </small>
                    </div>
                    <span className="passkey-bound-badge">
                      <LockKeyhole size={11} />
                      Locked
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="passkey-item">
                <div className="passkey-item-info">
                  <strong>Registered Device</strong>
                  <small>Active passkey bound to this account</small>
                </div>
                <span className="passkey-bound-badge">
                  <LockKeyhole size={11} />
                  Locked
                </span>
              </div>
            )}
            <p className="passkey-lock-note">
              <LockKeyhole size={13} />
              <span>
                Your fingerprint is locked to this device. Ask your faculty to reset it if you switch phones.
              </span>
            </p>
          </>
        ) : (
          <>
            <p className="passkey-empty">
              No fingerprint enrolled yet. Enroll this device to confirm classroom check-ins.
            </p>
            <button
              type="button"
              className="passkey-enroll-btn"
              onClick={() => {
                void handleEnroll()
              }}
              disabled={busy}
            >
              <Fingerprint size={15} />
              {busy ? "Enrolling fingerprint…" : "Enroll Fingerprint"}
            </button>
          </>
        )}

        {notice && (
          <p className="passkey-feedback success" role="status">
            <Check size={13} />
            <span>{notice}</span>
          </p>
        )}
        {error && (
          <p className="passkey-feedback error" role="alert">
            <X size={13} />
            <span>{error}</span>
          </p>
        )}
      </section>
      <section className="passkey-card password-card" aria-label="Change password">
        <button
          type="button"
          className="password-toggle-head"
          aria-expanded={passwordOpen}
          onClick={() => {
            setPasswordOpen((open) => {
              const nextOpen = !open
              if (!nextOpen) {
                setCurrentPassword("")
                setNewPassword("")
                setConfirmPassword("")
              }
              return nextOpen
            })
            setPasswordNotice("")
            setPasswordError("")
          }}
        >
          <span className="profile-setting-icon password-icon">
            <KeyRound size={17} />
          </span>
          <span className="profile-setting-copy">
            <strong>Change Password</strong>
            <small>Update your student portal password</small>
          </span>
          <span className="password-chevron">
            {passwordOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </span>
        </button>

        {passwordOpen && (
          <form className="password-form" onSubmit={handleChangePassword} noValidate>
            <div>
              <label className="field-label" htmlFor="current-password">
                CURRENT PASSWORD <span>REQUIRED</span>
              </label>
              <input
                className="text-input"
                id="current-password"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                placeholder="Enter current password"
                disabled={passwordBusy}
                required
              />
            </div>
            <div>
              <label className="field-label" htmlFor="new-password">
                NEW PASSWORD <span>MIN 8 CHARS</span>
              </label>
              <input
                className="text-input"
                id="new-password"
                type="password"
                autoComplete="new-password"
                minLength={8}
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                placeholder="At least 8 characters"
                disabled={passwordBusy}
                required
              />
            </div>
            <div>
              <label className="field-label" htmlFor="confirm-password">
                CONFIRM PASSWORD <span>MATCH</span>
              </label>
              <input
                className="text-input"
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                minLength={8}
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                placeholder="Re-enter new password"
                disabled={passwordBusy}
                required
              />
            </div>
            <button type="submit" className="passkey-enroll-btn" disabled={passwordBusy}>
              <KeyRound size={15} />
              {passwordBusy ? "Updating password…" : "Update Password"}
            </button>
          </form>
        )}

        {passwordNotice && (
          <p className="passkey-feedback success" role="status">
            <Check size={13} />
            <span>{passwordNotice}</span>
          </p>
        )}
        {passwordError && (
          <p className="passkey-feedback error" role="alert">
            <X size={13} />
            <span>{passwordError}</span>
          </p>
        )}
      </section>
      <button type="button" className="signout-button" onClick={onSignOut}>
        <ArrowDown size={16} /> Sign out
      </button>
      <p className="privacy-note">
        <ShieldCheck size={14} /> Student details are only visible to you.
      </p>
    </div>
  )
}

export function AttendanceApp() {
  const [hydrated, setHydrated] = useState(false)
  const [authenticated, setAuthenticated] = useState(false)
  const [activeView, setActiveView] = useState<View>("Home")
  const [historySubject, setHistorySubject] = useState<string>("All subjects")
  const [accessToken, setAccessToken] = useState("")
  const [demoMode, setDemoMode] = useState(DEFAULT_DEMO_MODE)
  const [dashboard, setDashboard] = useState<StudentDashboardData | null>(null)
  const [restoreError, setRestoreError] = useState("")
  const [retryingRestore, setRetryingRestore] = useState(false)
  const [sessionNotice, setSessionNotice] = useState("")

  const refreshDashboard = useCallback(async (token: string, useDemo: boolean) => {
    const data = await fetchStudentDashboard(token, useDemo)
    setDashboard(data)
    return data
  }, [])

  const restoreSession = useCallback(async (isCancelled?: () => boolean) => {
    setRestoreError("")
    try {
      const storedToken = window.sessionStorage.getItem(STORAGE_TOKEN_KEY)
      const storedDemo = window.sessionStorage.getItem(STORAGE_DEMO_KEY)
      const restoredDemo = storedDemo !== null ? storedDemo === "true" : DEFAULT_DEMO_MODE

      if (storedDemo !== null && !isCancelled?.()) {
        setDemoMode(restoredDemo)
      }

      if (!storedToken) {
        return
      }

      await verifyToken(storedToken, restoredDemo)
      const data = await fetchStudentDashboard(storedToken, restoredDemo)
      if (!isCancelled?.()) {
        setDemoMode(restoredDemo)
        setAccessToken(storedToken)
        setDashboard(data)
        setAuthenticated(true)
        setSessionNotice("")
      }
    } catch (caught) {
      if (isCancelled?.()) return
      if (isAuthError(caught)) {
        window.sessionStorage.removeItem(STORAGE_TOKEN_KEY)
        window.sessionStorage.removeItem(STORAGE_DEMO_KEY)
        setAuthenticated(false)
        setAccessToken("")
        setDashboard(null)
        setDemoMode(DEFAULT_DEMO_MODE)
      } else {
        setRestoreError(
          caught instanceof Error && caught.message
            ? caught.message
            : "Network error while restoring your session. Please retry."
        )
      }
    } finally {
      if (!isCancelled?.()) {
        setHydrated(true)
        setRetryingRestore(false)
      }
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    void restoreSession(() => cancelled)
    return () => {
      cancelled = true
    }
  }, [restoreSession])

  async function handleRetryRestore() {
    setRetryingRestore(true)
    await restoreSession()
  }

  async function handleLogin(enrollment: string, password: string, useDemo: boolean) {
    const session = await login(enrollment, password, useDemo)
    await verifyToken(session.access_token, useDemo)
    const data = await fetchStudentDashboard(session.access_token, useDemo)
    window.sessionStorage.setItem(STORAGE_TOKEN_KEY, session.access_token)
    window.sessionStorage.setItem(STORAGE_DEMO_KEY, String(useDemo))
    setRestoreError("")
    setSessionNotice("")
    setDemoMode(useDemo)
    setAccessToken(session.access_token)
    setDashboard(data)
    setAuthenticated(true)
    setHistorySubject("All subjects")
    setActiveView("Home")
  }

  function navigate(view: View) {
    setActiveView(view)
    window.scrollTo({ top: 0, behavior: "smooth" })
  }

  const signOut = useCallback(() => {
    window.sessionStorage.removeItem(STORAGE_TOKEN_KEY)
    window.sessionStorage.removeItem(STORAGE_DEMO_KEY)
    setAuthenticated(false)
    setAccessToken("")
    setDashboard(null)
    setDemoMode(DEFAULT_DEMO_MODE)
    setRestoreError("")
    setSessionNotice("")
    setHistorySubject("All subjects")
    setActiveView("Home")
  }, [])

  function inspectSubjectHistory(subjectId: string) {
    setHistorySubject(subjectId.trim() || "All subjects")
    navigate("History")
  }

  const handleSessionExpired = useCallback(() => {
    signOut()
    setSessionNotice("Your session expired. Please sign in again.")
  }, [signOut])

  const handlePasskeyChanged = useCallback(async () => {
    await refreshDashboard(accessToken, demoMode)
  }, [accessToken, demoMode, refreshDashboard])

  const handleAttendanceMarked = useCallback(async () => {
    await refreshDashboard(accessToken, demoMode)
  }, [accessToken, demoMode, refreshDashboard])

  const handleTokenRotated = useCallback((nextToken: string) => {
    window.sessionStorage.setItem(STORAGE_TOKEN_KEY, nextToken)
    setAccessToken(nextToken)
  }, [])

  if (!hydrated) {
    return (
      <div className="app-shell">
        <main className="loading-shell" role="status" aria-live="polite">
          <section className="loading-card">
            <span className="brand-mark">
              <Activity size={17} />
            </span>
            <strong>Smart Presence</strong>
            <p>Checking your student session…</p>
          </section>
        </main>
      </div>
    )
  }

  return (
    <div className="app-shell">
      {authenticated && dashboard ? (
        <>
          <Header view={activeView} student={dashboard.student} demoMode={demoMode} onNavigate={navigate} />
          <main className="main-content">
            {activeView === "Home" && (
              <HomeDashboard
                dashboard={dashboard}
                onNavigate={navigate}
                onInspectSubject={inspectSubjectHistory}
              />
            )}
            {activeView === "Scan QR" && (
              <Scanner
                accessToken={accessToken}
                demoMode={demoMode}
                biometricEnrolled={Boolean(dashboard.student.biometric_enrolled)}
                activeSession={dashboard.active_session}
                onPasskeyChanged={handlePasskeyChanged}
                onAttendanceMarked={handleAttendanceMarked}
                onSessionExpired={handleSessionExpired}
              />
            )}
            {activeView === "History" && (
              <History
                subjects={dashboard.subjects}
                history={dashboard.history}
                selectedSubject={historySubject}
                onSelectSubject={setHistorySubject}
              />
            )}
            {activeView === "Profile" && (
              <Profile
                student={dashboard.student}
                accessToken={accessToken}
                demoMode={demoMode}
                onPasskeyChanged={handlePasskeyChanged}
                onTokenRotated={handleTokenRotated}
                onSessionExpired={handleSessionExpired}
                onSignOut={signOut}
              />
            )}
          </main>
          <nav className="bottom-nav" aria-label="Primary navigation">
            {navigation.map(({ label, icon: Icon }) => (
              <button
                type="button"
                key={label}
                className={activeView === label ? "active" : ""}
                onClick={() => navigate(label)}
                aria-current={activeView === label ? "page" : undefined}
              >
                <Icon size={17} />
                <span>{label}</span>
              </button>
            ))}
          </nav>
          <span className={`mode-chip${demoMode ? " is-demo" : ""}`}>
            <i />
            {demoMode ? "DEMO MODE" : "LIVE"}
          </span>
        </>
      ) : (
        <LoginScreen
          key={demoMode ? "demo-login" : "live-login"}
          initialDemoMode={demoMode}
          restoreError={restoreError}
          retryingRestore={retryingRestore}
          sessionNotice={sessionNotice}
          onRetryRestore={() => {
            void handleRetryRestore()
          }}
          onDismissRestore={signOut}
          onLogin={handleLogin}
        />
      )}
    </div>
  )
}
