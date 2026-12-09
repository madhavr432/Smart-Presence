import {
  browserSupportsWebAuthn,
  platformAuthenticatorIsAvailable,
  startAuthentication,
  startRegistration,
  WebAuthnError,
} from "@simplewebauthn/browser"
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser"

export type AttendanceStatus = "PRESENT" | "ABSENT"
export type SubjectStatus = AttendanceStatus | "PENDING"

export class ApiError extends Error {
  status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = "ApiError"
    this.status = status
  }
}

export function isAuthError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403)
}

export interface StudentPasskey {
  passkey_id: number
  device_label: string | null
  rp_id: string
  created_at: string
}

export interface StudentProfile {
  enrollment_no: string
  student_name: string
  roll_no: number
  class_id: number
  branch: string
  section: string
  lab_batch: string | null
  biometric_enrolled?: boolean
  passkeys_count?: number
  passkeys?: StudentPasskey[]
}

export interface BiometricProof {
  challenge_id: number
  credential: AuthenticationResponseJSON | { demo: true }
}

export interface BleProof {
  verified: boolean
  device_name?: string
  device_id?: string
  service_uuid?: string
  beacon_payload?: string | null
  rssi?: number
  supported: boolean
}

export class BleUnsupportedError extends Error {
  unsupported = true as const

  constructor(
    message = "Web Bluetooth is not supported in this browser (such as iOS Safari)."
  ) {
    super(message)
    this.name = "BleUnsupportedError"
  }
}

interface WebBluetoothAdvertisingEvent extends Event {
  readonly rssi?: number
}

interface WebBluetoothGattCharacteristic {
  readValue?: () => Promise<DataView>
}

interface WebBluetoothGattService {
  getCharacteristic(characteristic: string): Promise<WebBluetoothGattCharacteristic>
}

interface WebBluetoothGattServer {
  readonly connected?: boolean
  connect(): Promise<WebBluetoothGattServer>
  getPrimaryService(service: string): Promise<WebBluetoothGattService>
  disconnect(): void
}

interface WebBluetoothDevice extends EventTarget {
  readonly id: string
  readonly name?: string
  readonly gatt?: WebBluetoothGattServer
  watchAdvertisements?: (options?: { signal?: AbortSignal }) => Promise<void>
}

type WebBluetoothScanFilter =
  | { namePrefix: string; services?: string[] }
  | { services: string[] }

type WebBluetoothRequestDeviceOptions =
  | {
      filters: WebBluetoothScanFilter[]
      optionalServices?: string[]
    }
  | {
      acceptAllDevices: boolean
      optionalServices?: string[]
    }

interface WebBluetoothNavigator {
  bluetooth?: {
    requestDevice(options: WebBluetoothRequestDeviceOptions): Promise<WebBluetoothDevice>
  }
}

export interface EnrollBiometricResponse {
  message: string
  passkey_id: number
  device_label: string | null
}

export interface SubjectItem {
  assignment_id?: number
  subject_id: string
  subject_name: string
  teacher_name: string
  room_no: string
  class_day: string
  start_time: string
  end_time: string
  lab_batch: string | null
  attended: number
  missed?: number
  total: number
  percentage?: number
  status?: SubjectStatus
}

export interface ActiveSessionItem {
  session_id: string | number
  subject_id: string
  subject_name: string
  teacher_name?: string
  room_no: string
  start_time: string
  end_time: string
  lab_batch: string | null
  status?: string
  already_marked?: boolean
  marked_status?: AttendanceStatus | null
  ble_required?: boolean
  ble_strict?: boolean
  ble_beacon_name?: string | null
  ble_service_uuid?: string | null
}

export interface SessionBleRequirements {
  session_id: string | number
  subject_id: string
  subject_name: string
  room_no: string
  lab_batch: string | null
  ble_required: boolean
  ble_strict: boolean
  ble_beacon_name: string | null
  ble_service_uuid: string | null
  already_marked: boolean
}

export interface HistoryItem {
  attendance_id?: number
  session_id: string | number
  subject_id: string
  subject_name: string
  teacher_name?: string | null
  room_no?: string | null
  lab_batch?: string | null
  started_at?: string | null
  session_date: string
  marked_at: string | null
  status: AttendanceStatus
  ble_verified?: boolean
}

export interface StudentDashboardData {
  student: StudentProfile
  overall_percentage: number
  total_attended: number
  total_classes: number
  total_missed: number
  active_session: ActiveSessionItem | null
  subjects: SubjectItem[]
  history: HistoryItem[]
}

export interface LoginResponse {
  enrollment_no: string
  student_name?: string
  access_token: string
  message?: string
}

export type MarkResponse =
  | { status: 200; message: "Attendance Marked PRESENT"; subject: string; marked_at: string }
  | { status: 409; message: string }
  | { status: 403; message: string }
  | { status: 404; message: string }

const API_BASE = (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").replace(/\/+$/, "")

function extractErrorDetail(body: unknown): string {
  if (Array.isArray(body) && typeof body[0] === "string") {
    return body[0]
  }
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>
    if (typeof record.detail === "string" && record.detail.trim()) {
      return record.detail.trim()
    }
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message.trim()
    }
  }
  return ""
}

async function parseJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

export async function login(
  enrollmentNo: string,
  password: string,
  demoMode: boolean
): Promise<LoginResponse> {
  if (demoMode) {
    return {
      enrollment_no: enrollmentNo || demoStudent.enrollment_no,
      student_name: demoStudent.student_name,
      access_token: "demo-student-token",
    }
  }

  const response = await fetch(`${API_BASE}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role: "student", login_id: enrollmentNo, password }),
  })

  const body = await parseJsonSafe(response)
  const detail = extractErrorDetail(body)

  if (!response.ok) {
    throw new ApiError(
      detail || "Unable to sign in. Check your enrollment number and password.",
      response.status
    )
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(
      detail || "Unable to sign in. Check your enrollment number and password.",
      response.status
    )
  }

  const record = body as Partial<LoginResponse>
  if (typeof record.access_token !== "string" || !record.access_token) {
    throw new ApiError(
      detail || "Unable to sign in. Check your enrollment number and password.",
      response.status
    )
  }

  return {
    enrollment_no: record.enrollment_no ?? enrollmentNo,
    student_name: record.student_name,
    access_token: record.access_token,
    message: record.message,
  }
}

export async function verifyToken(
  accessToken: string,
  demoMode: boolean
): Promise<{ enrollment_no: string; role: string }> {
  if (demoMode) {
    return { enrollment_no: demoStudent.enrollment_no, role: "student" }
  }

  const response = await fetch(`${API_BASE}/protected`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  const body = await parseJsonSafe(response)
  if (!response.ok) {
    const detail = extractErrorDetail(body)
    throw new ApiError(detail || "Your session has expired", response.status)
  }

  const payload =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as { enrollment_no?: unknown; role?: unknown })
      : null

  if (
    !payload ||
    payload.role !== "student" ||
    typeof payload.enrollment_no !== "string" ||
    !payload.enrollment_no.trim()
  ) {
    throw new ApiError("Student account required — please sign in with a student ID.", 403)
  }

  return {
    enrollment_no: payload.enrollment_no,
    role: "student",
  }
}

export async function fetchStudentDashboard(
  accessToken: string,
  demoMode: boolean
): Promise<StudentDashboardData> {
  if (demoMode) {
    const totalAttended = demoSubjects.reduce((sum, item) => sum + item.attended, 0)
    const totalClasses = demoSubjects.reduce((sum, item) => sum + item.total, 0)
    const totalMissed = Math.max(totalClasses - totalAttended, 0)
    const overallPercentage =
      totalClasses > 0 ? Math.round((totalAttended / totalClasses) * 100) : 0

    return {
      student: {
        ...demoStudent,
        biometric_enrolled: demoPasskeys.length > 0,
        passkeys_count: demoPasskeys.length,
        passkeys: demoPasskeys.map((item) => ({ ...item })),
      },
      overall_percentage: overallPercentage,
      total_attended: totalAttended,
      total_classes: totalClasses,
      total_missed: totalMissed,
      active_session: { ...demoActiveSession },
      subjects: demoSubjects.map((item) => ({
        ...item,
        percentage: item.total > 0 ? Math.round((item.attended / item.total) * 100) : 0,
      })),
      history: demoHistory.map((item) => ({ ...item })),
    }
  }

  const response = await fetch(`${API_BASE}/student/dashboard`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  const body = await parseJsonSafe(response)
  const detail = extractErrorDetail(body)

  if (response.status === 401 || response.status === 403) {
    throw new ApiError(
      detail || "Unauthorized — your session has expired. Please sign in again.",
      response.status
    )
  }

  if (!response.ok || !body || typeof body !== "object") {
    throw new ApiError(detail || "Unable to load student dashboard.", response.status)
  }

  const raw = body as Partial<StudentDashboardData> & {
    profile?: StudentProfile
    overall?: {
      attended?: number
      missed?: number
      total?: number
      percentage?: number
    }
    active_sessions?: (ActiveSessionItem & { session_token?: unknown })[]
  }
  const subjects: SubjectItem[] = Array.isArray(raw.subjects)
    ? raw.subjects.map((item) => {
        const attended = Number(item.attended ?? 0)
        const total = Number(item.total ?? 0)
        const missed =
          typeof item.missed === "number" ? Number(item.missed) : Math.max(0, total - attended)
        const percentage =
          typeof item.percentage === "number"
            ? Math.round(item.percentage)
            : total > 0
              ? Math.round((attended / total) * 100)
              : 0
        const rawStatus = typeof item.status === "string" ? item.status.toUpperCase() : ""
        const status: SubjectStatus | undefined =
          rawStatus === "PRESENT" || rawStatus === "ABSENT" || rawStatus === "PENDING"
            ? rawStatus
            : total === 0
              ? "PENDING"
              : undefined

        return {
          ...item,
          lab_batch: item.lab_batch ?? null,
          attended,
          missed,
          total,
          percentage,
          status,
        }
      })
    : []

  const history: HistoryItem[] = Array.isArray(raw.history)
    ? raw.history.map((item) => ({
        ...item,
        teacher_name: item.teacher_name ?? null,
        room_no: item.room_no ?? null,
        lab_batch: item.lab_batch ?? null,
        started_at: item.started_at ?? null,
        ble_verified: Boolean(item.ble_verified),
        marked_at:
          typeof item.marked_at === "string" && item.marked_at.trim() && item.marked_at.trim() !== "—"
            ? item.marked_at.trim()
            : null,
      }))
    : []

  const totalAttended =
    typeof raw.overall?.attended === "number"
      ? raw.overall.attended
      : typeof raw.total_attended === "number"
        ? raw.total_attended
        : subjects.reduce((sum, item) => sum + item.attended, 0)
  const totalClasses =
    typeof raw.overall?.total === "number"
      ? raw.overall.total
      : typeof raw.total_classes === "number"
        ? raw.total_classes
        : subjects.reduce((sum, item) => sum + item.total, 0)
  const totalMissed =
    typeof raw.overall?.missed === "number"
      ? raw.overall.missed
      : typeof raw.total_missed === "number"
        ? raw.total_missed
        : Math.max(totalClasses - totalAttended, 0)
  const overallPercentage =
    typeof raw.overall?.percentage === "number"
      ? Math.round(raw.overall.percentage)
      : typeof raw.overall_percentage === "number"
        ? Math.round(raw.overall_percentage)
        : totalClasses > 0
          ? Math.round((totalAttended / totalClasses) * 100)
          : 0

  const rawProfile = raw.profile ?? raw.student
  const rawPasskeys = Array.isArray(rawProfile?.passkeys)
    ? rawProfile.passkeys
    : Array.isArray((raw as { passkeys?: unknown }).passkeys)
      ? ((raw as { passkeys: StudentPasskey[] }).passkeys)
      : undefined
  const normalizedPasskeys: StudentPasskey[] | undefined = rawPasskeys
    ? rawPasskeys.map((item) => ({
        passkey_id: Number(item.passkey_id),
        device_label:
          typeof item.device_label === "string" && item.device_label.trim()
            ? item.device_label.trim()
            : null,
        rp_id: typeof item.rp_id === "string" ? item.rp_id : "",
        created_at: typeof item.created_at === "string" ? item.created_at : "",
      }))
    : undefined
  const passkeysCount =
    typeof rawProfile?.passkeys_count === "number"
      ? rawProfile.passkeys_count
      : normalizedPasskeys?.length
  const biometricEnrolled =
    typeof rawProfile?.biometric_enrolled === "boolean"
      ? rawProfile.biometric_enrolled
      : typeof (raw as { biometric_enrolled?: unknown }).biometric_enrolled === "boolean"
        ? ((raw as { biometric_enrolled: boolean }).biometric_enrolled)
        : normalizedPasskeys
          ? normalizedPasskeys.length > 0
          : typeof passkeysCount === "number"
            ? passkeysCount > 0
            : false

  const rawActiveSession =
    raw.active_session ??
    (Array.isArray(raw.active_sessions) && raw.active_sessions.length > 0
      ? raw.active_sessions[0]
      : null)

  return {
    student: {
      enrollment_no: rawProfile?.enrollment_no ?? "",
      student_name: rawProfile?.student_name ?? "Student",
      roll_no: Number(rawProfile?.roll_no ?? 0),
      class_id: Number(rawProfile?.class_id ?? 0),
      branch: rawProfile?.branch ?? "",
      section: rawProfile?.section ?? "",
      lab_batch: rawProfile?.lab_batch ?? null,
      biometric_enrolled: biometricEnrolled,
      passkeys_count: passkeysCount ?? 0,
      passkeys: normalizedPasskeys ?? [],
    },
    overall_percentage: overallPercentage,
    total_attended: totalAttended,
    total_classes: totalClasses,
    total_missed: totalMissed,
    active_session: rawActiveSession
      ? {
          session_id: rawActiveSession.session_id,
          subject_id: rawActiveSession.subject_id,
          subject_name: rawActiveSession.subject_name,
          teacher_name: rawActiveSession.teacher_name,
          room_no: rawActiveSession.room_no,
          start_time: rawActiveSession.start_time,
          end_time: rawActiveSession.end_time,
          lab_batch: rawActiveSession.lab_batch ?? null,
          status: rawActiveSession.status,
          already_marked: Boolean(rawActiveSession.already_marked),
          marked_status:
            rawActiveSession.marked_status === "PRESENT" ||
            rawActiveSession.marked_status === "ABSENT"
              ? rawActiveSession.marked_status
              : null,
          ble_required: Boolean(rawActiveSession.ble_required),
          ble_strict: Boolean(rawActiveSession.ble_strict),
          ble_beacon_name:
            typeof rawActiveSession.ble_beacon_name === "string" &&
            rawActiveSession.ble_beacon_name.trim()
              ? rawActiveSession.ble_beacon_name.trim()
              : null,
          ble_service_uuid:
            typeof rawActiveSession.ble_service_uuid === "string" &&
            rawActiveSession.ble_service_uuid.trim()
              ? rawActiveSession.ble_service_uuid.trim()
              : null,
        }
      : null,
    subjects,
    history,
  }
}

function assertWebAuthnAvailable(): void {
  if (typeof window === "undefined") {
    throw new Error("Biometric passkeys are only available in the browser.")
  }
  if (!window.isSecureContext) {
    throw new Error(
      "Device biometrics require HTTPS (or localhost). Open Smart Presence over a secure HTTPS connection."
    )
  }
  if (!browserSupportsWebAuthn()) {
    throw new Error(
      "This browser does not support WebAuthn fingerprint or Face ID passkeys. Try Chrome, Safari, or Edge."
    )
  }
}

export async function isPlatformBiometricAvailable(): Promise<boolean> {
  if (typeof window === "undefined" || !window.isSecureContext || !browserSupportsWebAuthn()) {
    return false
  }
  try {
    return await platformAuthenticatorIsAvailable()
  } catch {
    return false
  }
}

function getDefaultDeviceLabel(): string {
  if (typeof navigator === "undefined") return "Registered Device"
  const ua = navigator.userAgent || ""
  if (/android/i.test(ua)) return "Android Device"
  if (/iphone/i.test(ua)) return "iPhone"
  if (/ipad/i.test(ua)) return "iPad"
  if (/windows/i.test(ua)) return "Windows Device"
  if (/macintosh|mac os/i.test(ua)) return "Mac Device"
  return "Student Device"
}

function formatWebAuthnError(caught: unknown, mode: "enroll" | "assert"): Error {
  if (caught instanceof ApiError) {
    return caught
  }

  const causeName =
    caught instanceof WebAuthnError && caught.cause instanceof Error ? caught.cause.name : ""
  const errName =
    causeName || (caught instanceof Error ? caught.name : "")
  const errCode = caught instanceof WebAuthnError ? caught.code : ""

  if (errName === "NotAllowedError" || errName === "AbortError" || errCode === "ERROR_CEREMONY_ABORTED") {
    return new Error(
      mode === "assert"
        ? "Fingerprint prompt was cancelled or timed out. Tap Confirm with biometrics to try again."
        : "Fingerprint enrollment was cancelled or timed out. Tap Enroll Device Fingerprint to try again."
    )
  }

  if (errName === "InvalidStateError" || errCode === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") {
    return new Error("This device fingerprint is already enrolled for your account.")
  }

  if (errName === "SecurityError" || errCode === "ERROR_INVALID_DOMAIN" || errCode === "ERROR_INVALID_RP_ID") {
    return new Error(
      "Biometric verification failed security origin checks. Open the portal over HTTPS (or localhost)."
    )
  }

  if (
    errName === "NotSupportedError" ||
    errCode === "ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT" ||
    errCode === "ERROR_AUTHENTICATOR_MISSING_DISCOVERABLE_CREDENTIAL_SUPPORT"
  ) {
    return new Error(
      "Biometric passkeys (Fingerprint / Face ID) are not supported or set up on this device."
    )
  }

  if (caught instanceof Error && caught.message.trim()) {
    return new Error(caught.message)
  }

  return new Error(
    mode === "assert"
      ? "Unable to verify device biometrics. Please try again."
      : "Unable to enroll device fingerprint. Please try again."
  )
}

export async function enrollBiometricPasskey(
  accessToken: string,
  demoMode: boolean,
  deviceLabel?: string
): Promise<EnrollBiometricResponse> {
  if (demoMode) {
    await new Promise((resolve) => setTimeout(resolve, 450))
    if (demoPasskeys.length > 0) {
      throw new ApiError(
        "A device fingerprint is already bound to this account. Ask your faculty to reset it if you switch phones.",
        409
      )
    }
    const label = deviceLabel?.trim() || "Demo Device"
    const nextId = 1
    demoPasskeys.push({
      passkey_id: nextId,
      device_label: label,
      rp_id: "localhost",
      created_at: new Date().toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      }),
    })
    return {
      message: "Biometric fingerprint enrolled (Demo)",
      passkey_id: nextId,
      device_label: label,
    }
  }

  assertWebAuthnAvailable()

  const optionsRes = await fetch(`${API_BASE}/student/biometric/register/options`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  const optionsBody = await parseJsonSafe(optionsRes)
  const optionsDetail = extractErrorDetail(optionsBody)

  if (!optionsRes.ok || !optionsBody || typeof optionsBody !== "object") {
    throw new ApiError(
      optionsDetail ||
        (optionsRes.status === 409
          ? "A device fingerprint is already bound to your account. Ask your faculty to reset it if you switch phones."
          : "Unable to start device fingerprint enrollment."),
      optionsRes.status
    )
  }

  const optionsPayload = optionsBody as {
    challenge_id?: number
    options?: PublicKeyCredentialCreationOptionsJSON
  }
  if (typeof optionsPayload.challenge_id !== "number" || !optionsPayload.options) {
    throw new Error("Invalid registration options returned by server.")
  }

  let credential: RegistrationResponseJSON
  try {
    credential = await startRegistration({ optionsJSON: optionsPayload.options })
  } catch (caught) {
    throw formatWebAuthnError(caught, "enroll")
  }

  const resolvedLabel = deviceLabel?.trim() || getDefaultDeviceLabel()
  const verifyRes = await fetch(`${API_BASE}/student/biometric/register/verify`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      challenge_id: optionsPayload.challenge_id,
      credential,
      device_label: resolvedLabel,
    }),
  })
  const verifyBody = await parseJsonSafe(verifyRes)
  const verifyDetail = extractErrorDetail(verifyBody)

  if (!verifyRes.ok) {
    throw new ApiError(
      verifyDetail ||
        (verifyRes.status === 409
          ? "A device fingerprint is already bound to your account. Ask your faculty to reset it if you switch phones."
          : "Unable to verify device fingerprint enrollment."),
      verifyRes.status
    )
  }

  const verified =
    verifyBody && typeof verifyBody === "object"
      ? (verifyBody as Partial<EnrollBiometricResponse>)
      : {}

  return {
    message:
      typeof verified.message === "string" && verified.message.trim()
        ? verified.message
        : "Biometric fingerprint enrolled",
    passkey_id: Number(verified.passkey_id ?? 0),
    device_label:
      typeof verified.device_label === "string" && verified.device_label.trim()
        ? verified.device_label
        : resolvedLabel,
  }
}

export async function requestBiometricAssertion(
  accessToken: string,
  demoMode: boolean
): Promise<BiometricProof> {
  if (demoMode) {
    await new Promise((resolve) => setTimeout(resolve, 250))
    return { challenge_id: 0, credential: { demo: true } }
  }

  assertWebAuthnAvailable()

  const optionsRes = await fetch(`${API_BASE}/student/biometric/assert/options`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  const optionsBody = await parseJsonSafe(optionsRes)
  const optionsDetail = extractErrorDetail(optionsBody)

  if (!optionsRes.ok || !optionsBody || typeof optionsBody !== "object") {
    throw new ApiError(
      optionsDetail || "Unable to start biometric verification.",
      optionsRes.status
    )
  }

  const optionsPayload = optionsBody as {
    challenge_id?: number
    options?: PublicKeyCredentialRequestOptionsJSON
  }
  if (typeof optionsPayload.challenge_id !== "number" || !optionsPayload.options) {
    throw new Error("Invalid biometric challenge returned by server.")
  }

  let credential: AuthenticationResponseJSON
  try {
    credential = await startAuthentication({ optionsJSON: optionsPayload.options })
  } catch (caught) {
    throw formatWebAuthnError(caught, "assert")
  }

  return {
    challenge_id: optionsPayload.challenge_id,
    credential,
  }
}

export function isWebBluetoothSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    "bluetooth" in navigator &&
    window.isSecureContext &&
    Boolean((navigator as Navigator & WebBluetoothNavigator).bluetooth?.requestDevice)
  )
}

async function readBleRssi(device: WebBluetoothDevice): Promise<number | undefined> {
  const watchAdvertisements = device.watchAdvertisements
  if (typeof watchAdvertisements !== "function") {
    return undefined
  }
  const controller = new AbortController()
  let timeoutId: ReturnType<typeof setTimeout> | null = null

  return new Promise<number | undefined>((resolve) => {
    let settled = false
    const finish = (rssi?: number) => {
      if (settled) return
      settled = true
      if (timeoutId !== null) {
        clearTimeout(timeoutId)
        timeoutId = null
      }
      device.removeEventListener("advertisementreceived", onAdvertisement)
      try {
        controller.abort()
      } catch {
        // Ignore abort cleanup errors
      }
      resolve(rssi)
    }

    const onAdvertisement = (event: Event) => {
      const adv = event as WebBluetoothAdvertisingEvent
      if (typeof adv.rssi === "number" && Number.isFinite(adv.rssi)) {
        finish(adv.rssi)
      }
    }

    device.addEventListener("advertisementreceived", onAdvertisement)
    timeoutId = setTimeout(() => finish(undefined), 2000)

    try {
      void watchAdvertisements.call(device, { signal: controller.signal }).catch(() => {
        finish(undefined)
      })
    } catch {
      finish(undefined)
    }
  })
}

const BLE_BEACON_CHAR_UUID = "9f3a0002-7b4c-4d2e-9a10-5c8e00101001"

export async function fetchSessionRequirements(
  token: string,
  accessToken: string,
  demoMode: boolean
): Promise<SessionBleRequirements> {
  if (demoMode) {
    return {
      session_id: demoActiveSession.session_id,
      subject_id: demoActiveSession.subject_id,
      subject_name: demoActiveSession.subject_name,
      room_no: demoActiveSession.room_no,
      lab_batch: demoActiveSession.lab_batch ?? null,
      ble_required: Boolean(demoActiveSession.ble_required),
      ble_strict: Boolean(demoActiveSession.ble_strict),
      ble_beacon_name: demoActiveSession.ble_beacon_name ?? null,
      ble_service_uuid: demoActiveSession.ble_service_uuid ?? null,
      already_marked: token === "ALREADY-MARKED",
    }
  }

  const response = await fetch(
    `${API_BASE}/student/session/requirements?token=${encodeURIComponent(token)}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  )

  const body = await parseJsonSafe(response)
  const detail = extractErrorDetail(body)

  if (response.status === 401) {
    throw new ApiError(
      detail || "Unauthorized — your session has expired. Please sign in again.",
      401
    )
  }

  if (!response.ok || !body || typeof body !== "object" || Array.isArray(body)) {
    throw new ApiError(detail || "Unable to verify session requirements.", response.status)
  }

  const raw = body as Partial<SessionBleRequirements>
  return {
    session_id: raw.session_id ?? "",
    subject_id: typeof raw.subject_id === "string" ? raw.subject_id : "",
    subject_name: typeof raw.subject_name === "string" ? raw.subject_name : "",
    room_no: typeof raw.room_no === "string" ? raw.room_no : "",
    lab_batch: typeof raw.lab_batch === "string" && raw.lab_batch.trim() ? raw.lab_batch.trim() : null,
    ble_required: Boolean(raw.ble_required),
    ble_strict: Boolean(raw.ble_strict),
    ble_beacon_name:
      typeof raw.ble_beacon_name === "string" && raw.ble_beacon_name.trim()
        ? raw.ble_beacon_name.trim()
        : null,
    ble_service_uuid:
      typeof raw.ble_service_uuid === "string" && raw.ble_service_uuid.trim()
        ? raw.ble_service_uuid.trim()
        : null,
    already_marked: Boolean(raw.already_marked),
  }
}

export async function changeStudentPassword(
  currentPassword: string,
  newPassword: string,
  accessToken: string,
  demoMode: boolean
): Promise<{ message: string; access_token?: string }> {
  if (demoMode) {
    await new Promise((resolve) => setTimeout(resolve, 350))
    if (!currentPassword || !newPassword) {
      throw new ApiError("Current and new password are required.", 400)
    }
    if (currentPassword !== "student123") {
      throw new ApiError("Current password is incorrect.", 401)
    }
    if (newPassword.length < 8) {
      throw new ApiError("New password must be at least 8 characters.", 400)
    }
    return { message: "Password updated successfully (Demo)." }
  }

  const response = await fetch(`${API_BASE}/auth/change-password`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      current_password: currentPassword,
      new_password: newPassword,
    }),
  })

  const body = await parseJsonSafe(response)
  const detail = extractErrorDetail(body)

  if (!response.ok) {
    throw new ApiError(
      detail || "Unable to update password. Please verify your current password.",
      response.status
    )
  }

  const payload =
    body && typeof body === "object" && !Array.isArray(body)
      ? (body as { message?: unknown; access_token?: unknown })
      : null

  return {
    message:
      payload && typeof payload.message === "string" && payload.message.trim()
        ? payload.message.trim()
        : "Password updated successfully.",
    access_token:
      payload && typeof payload.access_token === "string" && payload.access_token.trim()
        ? payload.access_token.trim()
        : undefined,
  }
}

export async function scanBleProximity(options: {
  expectedName?: string | null
  expectedServiceUuid?: string | null
  demoMode: boolean
}): Promise<BleProof> {
  const expectedName = options.expectedName?.trim() || ""
  const expectedServiceUuid = (options.expectedServiceUuid?.trim() || "").toLowerCase()

  if (options.demoMode) {
    await new Promise((resolve) => setTimeout(resolve, 400))
    return {
      verified: true,
      device_name: expectedName || "SmartPresence-Laptop",
      service_uuid: expectedServiceUuid || undefined,
      beacon_payload: "SmartPresence-BLE",
      rssi: -54,
      supported: true,
    }
  }

  if (!isWebBluetoothSupported()) {
    throw new BleUnsupportedError(
      "Web Bluetooth is not supported in this browser (such as iOS Safari)."
    )
  }

  const bluetooth = (navigator as Navigator & WebBluetoothNavigator).bluetooth
  if (!bluetooth?.requestDevice) {
    throw new BleUnsupportedError(
      "Web Bluetooth is not supported in this browser (such as iOS Safari)."
    )
  }

  const requestOptions: WebBluetoothRequestDeviceOptions = expectedName
    ? {
        filters: [
          expectedServiceUuid
            ? { namePrefix: expectedName, services: [expectedServiceUuid] }
            : { namePrefix: expectedName },
        ],
        optionalServices: expectedServiceUuid ? [expectedServiceUuid] : [],
      }
    : expectedServiceUuid
      ? {
          filters: [{ services: [expectedServiceUuid] }],
          optionalServices: [expectedServiceUuid],
        }
      : {
          acceptAllDevices: true,
        }

  let device: WebBluetoothDevice
  try {
    device = await bluetooth.requestDevice(requestOptions)
  } catch (caught) {
    const errName = caught instanceof Error ? caught.name : ""
    if (errName === "NotFoundError" || errName === "AbortError") {
      throw new Error(
        "Bluetooth scan cancelled or matching classroom beacon not found nearby."
      )
    }
    if (errName === "NotSupportedError") {
      throw new BleUnsupportedError(
        "Web Bluetooth is not supported in this browser (such as iOS Safari)."
      )
    }
    if (errName === "SecurityError") {
      throw new Error(
        "Bluetooth access was blocked by browser security policy. Open Smart Presence over HTTPS."
      )
    }
    throw new Error(
      caught instanceof Error && caught.message.trim()
        ? caught.message
        : "Bluetooth scan failed. Please try again."
    )
  }

  let beaconPayload: string | null = null
  if (expectedServiceUuid && device.gatt) {
    let server: WebBluetoothGattServer | null = null
    let payloadMismatchError: Error | null = null
    try {
      server = await device.gatt.connect()
      const service = await server.getPrimaryService(expectedServiceUuid)
      try {
        const characteristic = await service.getCharacteristic(BLE_BEACON_CHAR_UUID)
        if (typeof characteristic.readValue === "function") {
          const dataView = await characteristic.readValue()
          const bytes = new Uint8Array(dataView.buffer, dataView.byteOffset, dataView.byteLength)
          const decoded = new TextDecoder("utf-8").decode(bytes).replace(/\0+$/, "").trim()
          if (decoded !== "SmartPresence-BLE") {
            payloadMismatchError = new Error(
              "Connected Bluetooth device did not return a valid Smart Presence beacon payload."
            )
          } else {
            beaconPayload = decoded
          }
        }
      } catch {
        // Optional characteristic read: primary service verification already succeeded
      }
      if (payloadMismatchError) {
        throw payloadMismatchError
      }
    } catch (caught) {
      if (caught === payloadMismatchError && payloadMismatchError) {
        throw payloadMismatchError
      }
      throw new Error(
        "Could not verify the Smart Presence BLE service on that device. Move closer to the instructor's laptop and retry."
      )
    } finally {
      try {
        server?.disconnect()
      } catch {
        // Ignore disconnect cleanup errors
      }
    }
  }

  const rssi = await readBleRssi(device)

  return {
    verified: true,
    device_name: device.name || expectedName || "Smart Presence Laptop",
    device_id: device.id,
    service_uuid: expectedServiceUuid || undefined,
    beacon_payload: beaconPayload,
    rssi,
    supported: true,
  }
}

export async function markAttendance(
  sessionToken: string,
  accessToken: string,
  demoMode: boolean,
  biometricProof?: BiometricProof,
  bleProof?: BleProof
): Promise<MarkResponse> {
  if (demoMode) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    if (sessionToken === "DEMO-SESSION-001") {
      return {
        status: 200,
        message: "Attendance Marked PRESENT",
        subject: "CS101 · Programming Fundamentals",
        marked_at: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      }
    }
    if (sessionToken === "ALREADY-MARKED") {
      return { status: 409, message: "Attendance already marked for this session" }
    }
    if (sessionToken === "CLOSED-SESSION") {
      return { status: 403, message: "Session is CLOSED" }
    }
    if (sessionToken === "WRONG-BATCH") {
      return {
        status: 403,
        message: "Class / Lab Batch mismatch — you are not eligible for this session",
      }
    }
    return { status: 404, message: "Invalid or expired session token" }
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
  }
  const payload: Record<string, unknown> = {}
  if (biometricProof) {
    payload.challenge_id = biometricProof.challenge_id
    payload.credential = biometricProof.credential
  }
  if (bleProof) {
    payload.ble_proof = {
      ...bleProof,
      beacon_payload: bleProof.beacon_payload ?? null,
    }
  }
  let requestBody: string | undefined
  if (Object.keys(payload).length > 0) {
    headers["Content-Type"] = "application/json"
    requestBody = JSON.stringify(payload)
  }

  const response = await fetch(
    `${API_BASE}/student/attendance/mark?token=${encodeURIComponent(sessionToken)}`,
    {
      method: "POST",
      headers,
      body: requestBody,
    }
  )

  const body = (await parseJsonSafe(response)) as Record<string, unknown> | null
  const detail = extractErrorDetail(body)

  if (response.status === 200) {
    return {
      status: 200,
      message: "Attendance Marked PRESENT",
      subject: typeof body?.subject === "string" && body.subject ? body.subject : "Class Session",
      marked_at: typeof body?.marked_at === "string" ? body.marked_at : "",
    }
  }

  if (response.status === 401) {
    throw new ApiError(
      detail || "Unauthorized — your session has expired. Please sign in again.",
      401
    )
  }

  if (response.status === 409) {
    return {
      status: 409,
      message: detail || "Attendance already marked for this session",
    }
  }

  if (response.status === 403) {
    const lowerDetail = detail.toLowerCase()
    if (
      lowerDetail.includes("ble") ||
      lowerDetail.includes("bluetooth") ||
      lowerDetail.includes("beacon") ||
      lowerDetail.includes("proximity")
    ) {
      return {
        status: 403,
        message: detail || "BLE classroom proximity verification is required for this session",
      }
    }
    if (
      lowerDetail.includes("biometric") ||
      lowerDetail.includes("fingerprint") ||
      lowerDetail.includes("enroll") ||
      lowerDetail.includes("passkey")
    ) {
      return {
        status: 403,
        message: detail || "Biometric fingerprint verification is required for this session",
      }
    }
    if (lowerDetail.includes("closed")) {
      return { status: 403, message: "Session is CLOSED" }
    }
    if (lowerDetail.includes("mismatch") || lowerDetail.includes("eligible")) {
      return {
        status: 403,
        message: "Class / Lab Batch mismatch — you are not eligible for this session",
      }
    }
    return {
      status: 403,
      message: detail || "You are not allowed to perform this action",
    }
  }

  if (response.status === 404) {
    return {
      status: 404,
      message: detail || "Invalid or expired session token",
    }
  }

  throw new ApiError(
    detail || `Unable to mark attendance (HTTP ${response.status})`,
    response.status
  )
}

const demoPasskeys: StudentPasskey[] = [
  {
    passkey_id: 1,
    device_label: "Demo Device",
    rp_id: "localhost",
    created_at: "Dec 1, 2026",
  },
]

// Demo fixtures used when NEXT_PUBLIC_DEMO_MODE / Demo Mode toggle is active.
export const demoStudent: StudentProfile = {
  enrollment_no: "TEST001",
  student_name: "Test Student One",
  roll_no: 9001,
  class_id: 1,
  branch: "CSE",
  section: "A",
  lab_batch: "A1",
  biometric_enrolled: true,
  passkeys_count: 1,
  passkeys: demoPasskeys,
}

export const demoActiveSession: ActiveSessionItem = {
  session_id: "01",
  subject_id: "CS101",
  subject_name: "Programming Fundamentals",
  teacher_name: "Dr. Ananya Rao",
  room_no: "101",
  start_time: "09:00 AM",
  end_time: "10:00 AM",
  lab_batch: "A1",
  status: "OPEN",
  already_marked: false,
  marked_status: null,
  ble_required: false,
  ble_strict: false,
  ble_beacon_name: "SmartPresence-Room101",
  ble_service_uuid: null,
}

export const demoSubjects: SubjectItem[] = [
  {
    subject_id: "CS101",
    subject_name: "Programming Fundamentals",
    teacher_name: "Dr. Ananya Rao",
    room_no: "101",
    class_day: "Today",
    start_time: "09:00",
    end_time: "10:00",
    lab_batch: "A1",
    attended: 18,
    total: 20,
    status: "PRESENT",
  },
  {
    subject_id: "CS102",
    subject_name: "Database Management Systems",
    teacher_name: "Prof. K. Mehta",
    room_no: "204",
    class_day: "Today",
    start_time: "11:00",
    end_time: "12:00",
    lab_batch: "A1",
    attended: 15,
    total: 18,
    status: "PRESENT",
  },
  {
    subject_id: "MA201",
    subject_name: "Discrete Mathematics",
    teacher_name: "Dr. S. Iyer",
    room_no: "312",
    class_day: "Today",
    start_time: "14:00",
    end_time: "15:00",
    lab_batch: "A1",
    attended: 12,
    total: 17,
    status: "ABSENT",
  },
]

export const demoHistory: HistoryItem[] = [
  {
    session_id: "S-1042",
    subject_id: "CS101",
    subject_name: "Programming Fundamentals",
    session_date: "Today, Dec 1",
    marked_at: "09:04 AM",
    status: "PRESENT",
  },
  {
    session_id: "S-1039",
    subject_id: "CS102",
    subject_name: "Database Management Systems",
    session_date: "Today, Dec 1",
    marked_at: "11:02 AM",
    status: "PRESENT",
  },
  {
    session_id: "S-1034",
    subject_id: "MA201",
    subject_name: "Discrete Mathematics",
    session_date: "Nov 28, 2026",
    marked_at: null,
    status: "ABSENT",
  },
  {
    session_id: "S-1027",
    subject_id: "CS101",
    subject_name: "Programming Fundamentals",
    session_date: "Nov 27, 2026",
    marked_at: "09:01 AM",
    status: "PRESENT",
  },
]
