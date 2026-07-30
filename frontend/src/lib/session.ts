// 세션 자동 로그아웃 관련 BFF 호출.
// 만료 시간·기준·경고 시점은 모두 백엔드 설정(Auth:Session)이 단일 출처이고,
// 프론트는 정책을 받아 화면(경고 모달·자동 로그아웃)만 처리한다.

import { ApiError, apiFetch } from "@/lib/api";

/** 자동 로그아웃으로 끊긴 뒤 로그인 화면에 붙는 사유 값 (`/login?reason=timeout`) */
export const SESSION_TIMEOUT_REASON = "timeout";

/** GET /api/auth/session/policy 응답 */
export interface SessionPolicy {
  /** 자동 로그아웃 사용 여부 */
  enabled: boolean;
  /** Idle=무활동 기준(활동하면 연장) / Absolute=로그인 시각 기준 고정 */
  mode: "Idle" | "Absolute";
  /** 만료까지의 시간(초) */
  timeoutSeconds: number;
  /** 만료 몇 초 전에 경고를 띄울지 (0이면 경고 없음) */
  warningSeconds: number;
}

/**
 * 세션 연장 결과.
 * - alive: 세션 유효 (expiresInSeconds가 null이면 만료 없음 = 자동 로그아웃 비활성)
 * - expired: 서버 세션이 이미 끊김(401)
 * - unknown: 네트워크·서버 오류로 판단 보류 — 기존 만료 기준을 유지한다
 */
export type SessionHeartbeat =
  | { status: "alive"; expiresInSeconds: number | null }
  | { status: "expired" }
  | { status: "unknown" };

/** 자동 로그아웃 정책 조회. 실패하면 null — 타이머를 켜지 않는다(서버 쿠키 만료가 최종 강제). */
export async function fetchSessionPolicy(): Promise<SessionPolicy | null> {
  try {
    return await apiFetch<SessionPolicy>("auth/session/policy", undefined, {
      redirectOnUnauthorized: false,
    });
  } catch {
    return null;
  }
}

/** 세션 연장 요청(Idle 모드) 또는 남은 시간 조회(Absolute 모드). */
export async function sendSessionHeartbeat(): Promise<SessionHeartbeat> {
  try {
    const res = await apiFetch<{ expiresInSeconds: number | null }>(
      "auth/session/heartbeat",
      { method: "POST" },
      // 401은 여기서 직접 처리한다 — 사유(reason=timeout)를 붙여 로그인 화면으로 보내기 위함
      { redirectOnUnauthorized: false },
    );
    return { status: "alive", expiresInSeconds: res?.expiresInSeconds ?? null };
  } catch (error) {
    return error instanceof ApiError && error.status === 401
      ? { status: "expired" }
      : { status: "unknown" };
  }
}
