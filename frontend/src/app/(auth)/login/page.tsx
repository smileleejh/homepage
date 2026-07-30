import type { Metadata } from "next";
import { Suspense } from "react";
import LoginForm from "./LoginForm";

export const metadata: Metadata = { title: "로그인" };

// P-07 로그인 (F-AUTH-03)
// 폼은 useSearchParams(returnUrl·reason)를 읽는 클라이언트 컴포넌트라 Suspense로 감싼다.
export default function LoginPage() {
  return (
    <Suspense
      fallback={<p className="text-center text-sm text-slate-500">불러오는 중…</p>}
    >
      <LoginForm />
    </Suspense>
  );
}
