// 리다이렉트 대상 주소 정리.
// 쿼리로 받은 이동 경로(returnUrl 등)를 그대로 쓰면 외부 사이트로 보내는 오픈 리다이렉트가 된다.

/**
 * 내부 경로만 통과시키는 리다이렉트 대상 정리.
 *
 * 통과 조건: `/`로 시작하고 `//`·`/\`로 시작하지 않는다.
 * (`//evil.com`은 스킴 상대 URL이라 슬래시로 시작해도 외부로 나가고, 일부 브라우저는 `\`를 `/`로 본다.)
 * 절대 URL·빈 값·제어문자가 섞인 값은 모두 fallback으로 되돌린다.
 */
export function resolveInternalPath(
  raw: string | null | undefined,
  fallback: string,
): string {
  if (!raw || !raw.startsWith("/")) return fallback;
  if (raw.startsWith("//") || raw.startsWith("/\\")) return fallback;

  // 제어문자(탭·개행 등)를 끼워 위 검사를 우회하는 경우 차단
  for (const char of raw) {
    const code = char.charCodeAt(0);
    if (code <= 0x1f || code === 0x7f) return fallback;
  }

  return raw;
}
