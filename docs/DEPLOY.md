# 배포 가이드 (Vercel + 별도 API 호스트)

- 문서 버전: v1.0
- 작성일: 2026-07-30
- 상위 문서: [PRD.md](./PRD.md) — 요구사항의 source of truth / [DESIGN.md](./DESIGN.md) §5 배포 토폴로지
- 범위: 프론트를 **Vercel**에, ASP.NET Core API를 **별도 호스트**에 올리는 경로(DESIGN §5 "안 A")의 준비 작업·설정·검증

---

## 1. 전제

**Vercel에는 Next.js 프론트만 올라간다.** Vercel에는 .NET 런타임이 없으므로 ASP.NET Core API는 다른 곳에 둬야 하고,
첨부파일 저장소도 별도로 필요하다. 즉 배포 작업의 대부분은 프론트가 아니라 **백엔드·인프라 쪽**이다.

```
[브라우저] ──HTTPS──▶ [Vercel: Next.js + BFF]  ──HTTPS──▶ [별도 호스트: ASP.NET Core API] ──▶ [Supabase]
                          www.example.com                      api.example.com                  └▶ [오브젝트 스토리지]
                                                                                                └▶ [이메일 서비스]
```

브라우저는 프론트 도메인 하나만 사용한다(BFF 패턴). 인증 쿠키는 API가 발급하고 BFF가 브라우저로 중계하므로,
쿠키의 도메인은 프론트 도메인이 되고 CORS·크로스사이트 쿠키 문제가 생기지 않는다. API는 브라우저에 직접 노출되지 않는다.

> **API가 없어도 공개 사이트 프리뷰 배포는 된다.** `lib/content.ts`의 `getContent`가 실패를 삼키고 기본 문구로
> 폴백하기 때문이다(CMS 영역만 기본값으로 보인다). 로그인·게시판·문의는 당연히 동작하지 않는다.
> 전체 구성 전에 화면만 확인하고 싶을 때 쓸 수 있는 경로다.

---

## 2. 먼저 확정할 결정 (PRD §9 열린 항목)

| 항목 | 선택지 | 영향 |
|---|---|---|
| **API 호스팅** | Azure App Service(DESIGN §5 안 A) / Render · Railway · Fly.io(Docker) | 아래 §4 전체 |
| **도메인** | 예: `www.example.com`(Vercel) + `api.example.com`(API) | 환경변수·이메일 링크·쿠키 |
| **이메일 발송 제공자** | SMTP(MailKit) / SendGrid / Azure Communication Services | §4.2 — **가입 차단 블로커** |
| **첨부 스토리지** | S3 호환(R2·S3) / Azure Blob / 영속 볼륨 | §4.3 — 파일 유실 |

---

## 3. 프론트 (Vercel) 작업

코드 변경은 거의 없고 프로젝트 설정이 대부분이다. `vercel.json`은 필요 없다(Next.js 프리셋 자동 인식).

### 3.1 프로젝트 설정

- **Root Directory: `frontend`** — 리포 루트의 `package.json`은 `npm --prefix frontend`로 위임만 하고 루트에
  `node_modules`를 두지 않는다(workspaces 미사용). Root Directory를 리포 루트로 두면 설치·빌드가 어긋난다.
- Framework Preset: Next.js (자동 인식). Build Command·Output은 기본값 그대로.

### 3.2 환경변수

`frontend/.env.local`은 `.gitignore` 대상이므로 Vercel 대시보드(Production·Preview 각각)에 직접 넣는다.

| 변수 | 값 | 사용처 | 주의 |
|---|---|---|---|
| `BACKEND_API_URL` | API의 **HTTPS** 주소 | `src/app/api/[...path]/route.ts`, `src/lib/content.ts` | 서버 전용(브라우저 노출 없음). 미설정 시 `http://localhost:5259` 폴백이라 반드시 설정 |
| `NEXT_PUBLIC_SITE_URL` | 프론트 도메인 | `src/lib/site.ts` → metadata·sitemap·robots | **빌드 시 번들에 인라인**된다 |

`NEXT_PUBLIC_SITE_URL` 주의점: 빌드 시점 값이 고정되므로 빌드 전에 설정해야 하고, Preview 배포는 URL이 매번
달라서 sitemap·robots·OG에 프로덕션 도메인이 박힌다. Preview 환경용 값을 따로 주거나, `site.ts`에
`VERCEL_PROJECT_PRODUCTION_URL` 폴백을 추가하는 것을 검토한다.

### 3.3 리포지토리

- Vercel Git 연동이 `origin`(GitHub)을 보므로 배포할 커밋을 **푸시**해 둔다.
- `.env*`, `.next`, `.vercel`은 이미 `frontend/.gitignore`에 있다.

---

## 4. 백엔드 작업 (어느 호스트를 쓰든 공통)

### 4.1 환경변수 / 운영 설정

`appsettings.json`의 값은 개발용이다. 아래는 환경변수 또는 운영 설정으로 주입한다(비밀은 소스관리 금지).

| 키 | 비고 |
|---|---|
| `ConnectionStrings:Default` | Supabase 연결 문자열 |
| `Frontend:BaseUrl` | **현재 `http://localhost:3000`** — 인증·비밀번호 재설정 메일의 링크 기준 주소. 프론트 도메인으로 바꾸지 않으면 메일 링크가 깨진다 |
| `Auth:AllowedEmailDomains` | 실제 회사 도메인 |
| `Auth:Session` | 자동 로그아웃 정책(DESIGN §4.5). 기본 30분 Idle |
| `Email:InquiryRecipients` | 문의 접수 알림 수신자. 비우면 알림을 보내지 않고 경고 로그만 남는다 |
| `Seed:AdminEmail` / `Seed:AdminPassword` | 관리자 부트스트랩. 시드 후 복구 스위치는 `false`로 유지 |
| `Network:TrustedProxies` | §4.5 참고 |

그리고 마이그레이션 적용(`dotnet ef database update`) 후 관리자 시드 계정으로 로그인되는지 확인한다.

### 4.2 실제 이메일 발송기 구현 — **최우선 블로커**

`Program.cs`가 `LoggingEmailSender` / `LoggingAppEmailSender`(로그 출력)를 등록하고 있고,
Identity는 `SignIn.RequireConfirmedEmail = true`다. 운영에서 인증 메일이 실제로 나가지 않으면
**아무도 가입·로그인할 수 없다.** `IEmailSender<ApplicationUser>`와 `IAppEmailSender`의 실제 구현으로 교체한다.

### 4.3 첨부 저장 위치

`Api/AttachmentEndpoints.cs`가 `ContentRootPath/uploads` 로컬 디스크에 저장한다. 컨테이너·App Service는
재배포하면 파일시스템이 초기화되고 스케일아웃 시 인스턴스마다 파일이 갈린다. DESIGN §4.6대로 오브젝트
스토리지로 옮기거나(권장), 최소한 영속 볼륨을 붙인다. DB에는 지금처럼 key만 남긴다.

### 4.4 HTTPS 리다이렉트 — `XForwardedProto` 누락

`Program.cs`는 non-Development에서 `UseHttpsRedirection()`을 켜지만, `ForwardedHeadersOptions`에
`ForwardedHeaders.XForwardedFor`만 지정한다. TLS를 앞단 프록시가 종료하는 호스트(App Service·Render 등)에서는
앱이 요청을 http로 보게 되어 **리다이렉트 루프**가 난다. `XForwardedProto`를 함께 켜야 한다.

### 4.5 클라이언트 IP 복원 (Rate Limit·문의 IP)

`Program.cs`는 `Network:TrustedProxies`에 등록된 IP가 붙인 `X-Forwarded-For`만 신뢰한다(기본 신뢰 대상은 루프백).
**Vercel 함수의 egress IP는 동적**이라 목록에 넣을 수 없다. 그대로 두면

- 문의 스팸 방지용 IP 기준 Rate Limit이 전원 공용 한도로 무너지고,
- `inquiries.CreatedIp`에 Vercel IP만 남는다.

대응안: 정적 egress IP(유료 플랜) / `KnownNetworks`로 대역 등록 / BFF가 붙이는 비밀 헤더를 신뢰하도록 변경.
어느 쪽도 못 쓰면 IP 기준 제한의 한계를 인정하고 다른 스팸 방지 수단(허니팟·캡차)에 무게를 둔다.

### 4.6 CORS 정리

`Program.cs`의 CORS 정책이 `http://localhost:3000`을 하드코딩한다. BFF만 쓰는 운영 구성에서는 불필요하므로
설정값으로 빼거나 제거한다.

---

## 5. Vercel 제약으로 설계를 바꿔야 하는 것 — 첨부파일 4.5MB

**Vercel Functions는 요청·응답 본문이 4.5MB로 제한**된다(초과 시 `413 FUNCTION_PAYLOAD_TOO_LARGE`).
그런데 `Upload:MaxFileSizeBytes`는 10MB이고, 첨부 업로드·다운로드가 모두 BFF(`src/app/api/[...path]/route.ts`)를
지난다. 따라서 **4.5MB를 넘는 첨부는 업로드도 다운로드도 실패한다.**

선택지:

1. `Upload:MaxFileSizeBytes`를 4MB 수준으로 내린다(가장 간단, 요구사항 축소).
2. 첨부만 BFF를 우회해 스토리지에 presigned URL로 직접 올리고 받는다(DESIGN §4.6이 이미 확장안으로 언급).

덧붙여 `route.ts`는 요청 본문을 `arrayBuffer()`로 통째 버퍼링한다. 큰 파일에서는 메모리·시간 부담이 있어
스트리밍 전달로 바꾸는 것을 검토한다.

---

## 6. 배포 순서

1. §2의 결정 4건 확정
2. 이메일 발송기(§4.2) · 첨부 스토리지(§4.3) 구현
3. `XForwardedProto`(§4.4) · IP 복원(§4.5) · CORS(§4.6) 정리
4. 첨부 용량 정책 결정(§5)
5. API 배포 → 마이그레이션 적용 → 관리자 시드 → HTTPS로 접근 확인
6. Vercel 프로젝트 생성(Root Directory `frontend`, 환경변수) → 커밋 푸시 → 배포
7. 도메인 연결(프론트·API)
8. §7 스모크 테스트

---

## 7. 배포 후 스모크 테스트

| 항목 | 확인 방법 |
|---|---|
| BFF ↔ API 연결 | 프론트 도메인에서 `/api/health` → `{"status":"ok"}` |
| 공개 사이트 | 홈·소개·오시는 길 렌더, CMS 영역이 기본값이 아닌 실제 콘텐츠인지 |
| SEO | `/sitemap.xml`·`/robots.txt`의 절대주소가 프론트 도메인인지(localhost 아님) |
| 가입 → 인증메일 | 실제 메일 수신, 링크가 프론트 도메인인지(`Frontend:BaseUrl`) |
| 로그인 | 쿠키가 프론트 도메인에 `HttpOnly`·`Secure`로 설정되는지 |
| 세션 자동 로그아웃 | `/api/auth/session/policy` 값 확인, 경고 모달 → 만료 → `/login?reason=timeout` |
| 문의 접수 | 저장 + 담당자 알림 메일, 관리자 목록 노출 |
| 게시판 첨부 | 용량 정책 경계값 업로드·다운로드(§5) |
| 권한 | 비로그인으로 `/board`·`/admin` 접근 차단, employee로 `/admin` 차단 |

---

## 8. 참고

- 배포 토폴로지 비교(안 A/B): [DESIGN.md](./DESIGN.md) §5
- 인증·BFF·세션 자동 로그아웃 상세: [DESIGN.md](./DESIGN.md) §4.5, §8.3(PRD)
- 미결정 항목 원본: [PRD.md](./PRD.md) §9
