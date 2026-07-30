using backend.Infrastructure;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Options;

namespace backend.Api;

/// <summary>
/// 자동 로그아웃 정책 — 프론트 타이머가 서버 설정을 그대로 따르도록 내려준다.
/// (화면에 표시할 값이라 비밀이 아니고, 로그인 화면에서도 필요하다.)
/// </summary>
public record SessionPolicyResponse(
    bool Enabled,
    string Mode,
    int TimeoutSeconds,
    int WarningSeconds);

/// <summary>세션 상태 — <c>ExpiresInSeconds</c>가 null이면 만료 시각이 없다(자동 로그아웃 비활성)</summary>
public record SessionStatusResponse(int? ExpiresInSeconds);

public static class SessionEndpoints
{
  public static IEndpointRouteBuilder MapSessionEndpoints(this IEndpointRouteBuilder app)
  {
    var session = app.MapGroup("/api/auth/session");

    // 공개: 자동 로그아웃 정책 조회 — 보호 영역 셸이 타이머·경고 시점을 맞추는 데 쓴다
    session.MapGet("/policy", (IOptions<AuthSessionOptions> optionsAccessor) =>
    {
      var options = optionsAccessor.Value;
      return Results.Ok(new SessionPolicyResponse(
          options.Enabled,
          options.Mode.ToString(),
          (int)options.Timeout.TotalSeconds,
          options.EffectiveWarningSeconds));
    });

    // 세션 연장 / 남은 시간 조회.
    // Idle 모드는 쿠키를 지금 시각으로 재발급해 만료를 미루고, Absolute 모드는 남은 시간만 알려준다.
    session.MapPost("/heartbeat", async (
        HttpContext http,
        IOptions<AuthSessionOptions> optionsAccessor) =>
    {
      var options = optionsAccessor.Value;
      var auth = await http.AuthenticateAsync(IdentityConstants.ApplicationScheme);
      if (!auth.Succeeded || auth.Principal is null)
      {
        return Results.Unauthorized();
      }

      var now = DateTimeOffset.UtcNow;

      if (!options.Enabled)
      {
        // 자동 로그아웃 비활성 — 연장하지 않고 쿠키 자체의 남은 시간만 알려준다
        var expiresUtc = auth.Properties?.ExpiresUtc;
        return Results.Ok(new SessionStatusResponse(
            expiresUtc is null
                ? null
                : (int)Math.Max(0, (expiresUtc.Value - now).TotalSeconds)));
      }

      if (options.Mode == SessionTimeoutMode.Absolute)
      {
        // 활동으로 연장되지 않는 모드 — 로그인 시각 기준으로 남은 시간만 계산한다
        var start = SessionTimeoutSetup.ReadSessionStart(auth.Properties);
        var remaining = start is null ? options.Timeout : options.Timeout - (now - start.Value);
        return Results.Ok(new SessionStatusResponse((int)Math.Max(0, remaining.TotalSeconds)));
      }

      // Idle 모드: sliding 갱신은 만료 창의 절반이 지나야 일어나므로, 응답으로 알려주는 남은 시간과
      // 실제 쿠키 만료가 어긋난다. 여기서 쿠키를 직접 재발급해 둘을 일치시킨다.
      // 발급·만료 시각을 비워야 쿠키 핸들러가 (지금 + ExpireTimeSpan)으로 다시 계산한다.
      var properties = auth.Properties ?? new AuthenticationProperties();
      properties.IssuedUtc = null;
      properties.ExpiresUtc = null;
      await http.SignInAsync(IdentityConstants.ApplicationScheme, auth.Principal, properties);

      return Results.Ok(new SessionStatusResponse((int)options.Timeout.TotalSeconds));
    }).RequireAuthorization();

    return app;
  }
}
