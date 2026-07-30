"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { requestLogout, useAuthed } from "@/lib/auth";
import {
  SESSION_TIMEOUT_REASON,
  fetchSessionPolicy,
  sendSessionHeartbeat,
  type SessionPolicy,
} from "@/lib/session";

// 활동으로 볼 이벤트 — 포인터·키보드·휠·터치.
// 마우스 이동(mousemove)은 넣지 않는다. 커서가 스쳐 지나가는 것까지 활동으로 세면
// 자동 로그아웃이 사실상 동작하지 않는다.
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

// 같은 브라우저의 다른 탭과 활동을 공유하는 localStorage 키.
// 한 탭에서 작업 중이면 다른 탭도 만료되지 않게 한다.
const ACTIVITY_STORAGE_KEY = "session.lastActivity";

const ACTIVITY_THROTTLE_MS = 1_000;    // 활동 기록 최소 간격
const BROADCAST_THROTTLE_MS = 5_000;   // 탭 간 공유(localStorage 쓰기) 최소 간격
const TICK_MS = 1_000;                 // 남은 시간 계산 주기
const MIN_HEARTBEAT_MS = 30_000;       // 서버 세션 갱신 최소 간격

/**
 * 만료 시 화면 처리 방식.
 * - `login`: 로그인 화면으로 보내고 복귀 주소를 남긴다 — 로그인이 필요한 보호 영역.
 * - `stay`: 현재 페이지에 머문 채 새로고침만 한다 — 공개 영역. 읽던 화면에서 끌어내지 않는다.
 */
export type SessionExpireBehavior = "login" | "stay";

/** 남은 시간 표시 — 60초 이상이면 "n분 n초" */
function formatRemaining(seconds: number): string {
  if (seconds < 60) return `${seconds}초`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes}분` : `${minutes}분 ${rest}초`;
}

// 모달 안에서 포커스를 받을 수 있는 요소들.
// 모드에 따라 버튼 구성이 달라지므로(Absolute에는 연장 버튼이 없다) 고정 ref 대신 매번 조회한다.
function getFocusableIn(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>("button:not([disabled])"));
}

/**
 * 세션 자동 로그아웃 가드 — 로그인 사용자가 머무는 레이아웃에 상주한다.
 *
 * 만료 시간·기준·경고 시점은 서버 설정(`Auth:Session`)을 `/api/auth/session/policy`로 받아 따른다.
 * 최종 강제는 서버의 인증 쿠키 만료이고, 이 컴포넌트는 만료 전 경고와 화면 정리를 맡는다.
 *
 * 만료 시각은 두 가지 중 이른 쪽으로 정한다.
 * - 활동 기준: 마지막 활동 + 만료 시간 (Idle 모드에서만 갱신)
 * - 서버 기준: 마지막 하트비트 응답의 남은 시간 (서버 쿠키의 실제 만료)
 *
 * 공개 영역에도 장착되므로 비로그인 방문자에게는 아무 것도 하지 않는다(정책 조회·타이머 없음).
 */
export default function SessionTimeoutGuard({
  expireBehavior = "login",
}: {
  expireBehavior?: SessionExpireBehavior;
}) {
  // 비로그인 방문자에게 타이머가 돌지 않도록 하는 게이트 — null=확인 중, false=비로그인
  const [authed] = useAuthed();
  const [policy, setPolicy] = useState<SessionPolicy | null>(null);
  // 경고 구간에서만 남은 시간을 상태로 들고 있는다(그 외에는 null이라 리렌더가 없다)
  const [remainingMs, setRemainingMs] = useState<number | null>(null);
  const [extending, setExtending] = useState(false);

  const policyRef = useRef<SessionPolicy | null>(null);
  const activityDeadlineRef = useRef(Number.POSITIVE_INFINITY);
  const serverDeadlineRef = useRef(Number.POSITIVE_INFINITY);
  const lastActivityRef = useRef(0);
  const lastBroadcastRef = useRef(0);
  const lastHeartbeatRef = useRef(0);
  const warningRef = useRef(false);
  const expiredRef = useRef(false);
  // 연장 중복 실행 방지 — 버튼은 비활성화로 막히지만 Escape는 연타할 수 있다
  const extendingRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  // 모달이 열리기 직전의 포커스 — 연장으로 닫힐 때 되돌린다
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  const warningVisible = remainingMs !== null;
  const isIdleMode = policy?.mode === "Idle";

  // 자동 로그아웃 실행 — 서버 세션을 끊고 영역에 맞게 화면을 정리한다
  const expireSession = useCallback(async () => {
    if (expiredRef.current) return;
    expiredRef.current = true;
    await requestLogout();

    if (expireBehavior === "stay") {
      // 공개 영역 — 로그인 화면으로 끌고 가지 않고 헤더의 로그인 상태만 갱신한다
      window.location.reload();
      return;
    }

    const { pathname, search } = window.location;
    const returnUrl = encodeURIComponent(`${pathname}${search}`);
    window.location.replace(
      `/login?reason=${SESSION_TIMEOUT_REASON}&returnUrl=${returnUrl}`,
    );
  }, [expireBehavior]);

  // 서버 세션 갱신(Idle) 또는 남은 시간 확인(Absolute)
  const syncSession = useCallback(async () => {
    lastHeartbeatRef.current = Date.now();
    const result = await sendSessionHeartbeat();
    if (result.status === "expired") {
      await expireSession();
      return;
    }
    // 네트워크 오류(unknown)면 기존 기준을 유지한다 — 잠깐 끊긴 것으로 로그아웃시키지 않는다
    if (result.status !== "alive") return;

    serverDeadlineRef.current =
      result.expiresInSeconds === null
        ? Number.POSITIVE_INFINITY
        : Date.now() + result.expiresInSeconds * 1_000;
  }, [expireSession]);

  // 사용자 활동 기록 — Idle 모드에서만 만료를 미룬다
  const registerActivity = useCallback(
    (broadcast: boolean) => {
      const current = policyRef.current;
      if (!current?.enabled || expiredRef.current) return;
      // 경고가 떠 있는 동안은 버튼으로만 연장한다(모달 뒤를 무심코 클릭해 연장되는 것 방지)
      if (warningRef.current) return;
      if (current.mode !== "Idle") return;

      const now = Date.now();
      if (now - lastActivityRef.current < ACTIVITY_THROTTLE_MS) return;
      lastActivityRef.current = now;

      const timeoutMs = current.timeoutSeconds * 1_000;
      activityDeadlineRef.current = now + timeoutMs;

      // 서버 쿠키도 주기적으로 늘려 준다 — 만료 창의 1/3마다 한 번
      const heartbeatInterval = Math.max(MIN_HEARTBEAT_MS, timeoutMs / 3);
      if (now - lastHeartbeatRef.current >= heartbeatInterval) void syncSession();

      if (broadcast && now - lastBroadcastRef.current >= BROADCAST_THROTTLE_MS) {
        lastBroadcastRef.current = now;
        try {
          window.localStorage.setItem(ACTIVITY_STORAGE_KEY, String(now));
        } catch {
          // 저장 불가(프라이빗 모드 등) — 탭 간 공유만 생략하고 이 탭의 타이머는 그대로 쓴다
        }
      }
    },
    [syncSession],
  );

  // 세션 연장 — 서버 쿠키를 갱신하고 활동 기준도 지금으로 되돌린다
  const keepSessionAlive = useCallback(async () => {
    if (extendingRef.current) return;
    extendingRef.current = true;
    setExtending(true);
    await syncSession();
    extendingRef.current = false;
    setExtending(false);
    if (expiredRef.current) return;

    const current = policyRef.current;
    const now = Date.now();
    lastActivityRef.current = now;
    if (current?.mode === "Idle") {
      activityDeadlineRef.current = now + current.timeoutSeconds * 1_000;
    }
    warningRef.current = false;
    setRemainingMs(null);
  }, [syncSession]);

  // 정책 조회 — 로그인 사용자에게만, 실패하면 타이머를 켜지 않는다
  useEffect(() => {
    if (authed !== true) return;

    let active = true;
    fetchSessionPolicy().then((value) => {
      if (!active || !value) return;
      policyRef.current = value;
      setPolicy(value);
    });
    return () => {
      active = false;
    };
  }, [authed]);

  // 활동 감지 + 만료 감시
  useEffect(() => {
    if (!policy?.enabled) return;

    const timeoutMs = policy.timeoutSeconds * 1_000;
    const warningMs = policy.warningSeconds * 1_000;

    // 시작 기준. Absolute 모드는 활동으로 연장되지 않으므로 활동 기준을 두지 않고,
    // 아래 첫 하트비트가 알려주는 서버 기준(로그인 시각 + 만료 시간)만 쓴다.
    activityDeadlineRef.current =
      policy.mode === "Idle" ? Date.now() + timeoutMs : Number.POSITIVE_INFINITY;
    serverDeadlineRef.current = Date.now() + timeoutMs;
    void syncSession();

    function handleActivity() {
      registerActivity(true);
    }

    function handleStorage(event: StorageEvent) {
      // 다른 탭의 활동 — 이 탭도 함께 연장한다(공유는 하지 않는다: 무한 반사 방지)
      if (event.key === ACTIVITY_STORAGE_KEY) registerActivity(false);
    }

    function tick() {
      const deadline = Math.min(activityDeadlineRef.current, serverDeadlineRef.current);
      const left = deadline - Date.now();
      if (left <= 0) {
        void expireSession();
        return;
      }
      const inWarning = warningMs > 0 && left <= warningMs;
      warningRef.current = inWarning;
      setRemainingMs(inWarning ? left : null);
    }

    function handleVisibility() {
      // 백그라운드 탭은 타이머가 억제되므로, 돌아온 즉시 만료를 확인한다
      if (document.visibilityState === "visible") tick();
    }

    for (const type of ACTIVITY_EVENTS) {
      window.addEventListener(type, handleActivity, { passive: true });
    }
    window.addEventListener("storage", handleStorage);
    document.addEventListener("visibilitychange", handleVisibility);
    const timer = window.setInterval(tick, TICK_MS);

    return () => {
      for (const type of ACTIVITY_EVENTS) {
        window.removeEventListener(type, handleActivity);
      }
      window.removeEventListener("storage", handleStorage);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.clearInterval(timer);
    };
  }, [policy, registerActivity, syncSession, expireSession]);

  // 경고 모달 열림 처리 — 포커스 이동·배경 스크롤 잠금, 닫힐 때 원복
  useEffect(() => {
    if (!warningVisible) return;

    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    getFocusableIn(dialogRef.current)[0]?.focus();

    // 모달 뒤 배경이 스크롤되지 않게 잠근다
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previousOverflow;
      restoreFocusRef.current?.focus();
      restoreFocusRef.current = null;
    };
  }, [warningVisible]);

  // 경고 모달 키 처리 — 포커스 트랩 + Escape.
  // 포커스가 (연장 중 버튼 비활성화 등으로) 모달 밖으로 밀려도 잡히도록 document에 붙인다.
  useEffect(() => {
    if (!warningVisible) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        // Escape를 "계속 이용하기"로 본다 — 이 모달의 목적이 연장 기회 제공이라,
        // 그냥 닫으면 곧 로그아웃되어 사용자가 의도한 것과 반대 결과가 된다.
        // 연장이 불가한 Absolute 모드에서는 무동작.
        if (policyRef.current?.mode === "Idle") {
          event.preventDefault();
          void keepSessionAlive();
        }
        return;
      }

      if (event.key !== "Tab") return;

      const focusable = getFocusableIn(dialogRef.current);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const inside = dialogRef.current?.contains(active ?? null) ?? false;

      // 모달 밖으로 나가지 않게 순환시킨다
      if (event.shiftKey && (!inside || active === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || active === last)) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [warningVisible, keepSessionAlive]);

  // 즉시 로그아웃 — 사용자가 선택한 것이므로 만료 안내 없이 공개 홈으로 보낸다
  async function handleLogoutNow() {
    expiredRef.current = true;
    await requestLogout();
    window.location.replace("/");
  }

  if (remainingMs === null) return null;

  const seconds = Math.max(0, Math.ceil(remainingMs / 1_000));

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="session-timeout-title"
      aria-describedby="session-timeout-description"
      className="fixed inset-0 z-100 grid place-items-center bg-slate-900/50 p-6 backdrop-blur-sm"
    >
      <div
        ref={dialogRef}
        className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl shadow-slate-900/20"
      >
        <h2 id="session-timeout-title" className="text-lg font-bold">
          잠시 후 자동 로그아웃됩니다
        </h2>
        <p
          id="session-timeout-description"
          className="mt-2 text-sm leading-relaxed text-slate-600"
        >
          {isIdleMode
            ? "장시간 활동이 없어 보안을 위해 로그아웃됩니다."
            : "로그인 후 이용 가능 시간이 끝나 로그아웃됩니다."}
          <br />
          남은 시간{" "}
          <strong className="font-semibold text-indigo-600">
            {formatRemaining(seconds)}
          </strong>
          {isIdleMode ? " — 계속 이용하시려면 아래를 눌러 주세요." : null}
        </p>

        <div className="mt-5 flex gap-2">
          {isIdleMode && (
            <button
              type="button"
              onClick={keepSessionAlive}
              disabled={extending}
              className="btn btn-accent flex-1 px-4! py-2.5!"
            >
              {extending ? "연장 중…" : "계속 이용하기"}
            </button>
          )}
          <button
            type="button"
            onClick={handleLogoutNow}
            className="btn btn-outline flex-1 px-4! py-2.5!"
          >
            지금 로그아웃
          </button>
        </div>
      </div>
    </div>
  );
}
