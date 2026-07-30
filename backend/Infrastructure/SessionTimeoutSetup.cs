using System.Globalization;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Identity;

namespace backend.Infrastructure;

/// <summary>
/// 세션 자동 로그아웃 — Identity 인증 쿠키의 만료를 <see cref="AuthSessionOptions"/>로 제어한다.
///
/// Idle 모드는 쿠키의 sliding 만료가 그대로 처리해 주지만, Absolute 모드는 그것만으로는 부족하다.
/// 보안 스탬프 재검증(SecurityStampValidator)이 주기적으로 쿠키를 재발급하면서 만료를 뒤로 밀기 때문에,
/// 로그인 시각을 인증 속성에 새겨 두고 매 요청에서 직접 검사해야 한다.
/// </summary>
public static class SessionTimeoutSetup
{
  /// <summary>로그인 시각을 담는 인증 속성 키 — 쿠키가 재발급돼도 값이 함께 실려 유지된다</summary>
  public const string SessionStartKey = "session.start";

  /// <summary>
  /// 인증 쿠키에 자동 로그아웃 설정을 적용한다.
  /// Identity가 세운 쿠키 옵션을 덮어써야 하므로 <c>AddIdentityApiEndpoints</c> 뒤에 호출할 것.
  /// </summary>
  public static IServiceCollection AddSessionTimeout(
      this IServiceCollection services,
      AuthSessionOptions options)
  {
    if (!options.Enabled)
    {
      return services;   // 기능을 끈 경우 Identity 기본 만료를 건드리지 않는다
    }

    services.ConfigureApplicationCookie(cookie =>
    {
      cookie.ExpireTimeSpan = options.Timeout;
      // Idle이면 요청이 올 때마다 만료를 미루고(sliding), Absolute면 로그인 시각 기준으로 고정한다
      cookie.SlidingExpiration = options.Mode == SessionTimeoutMode.Idle;

      // 로그인 시각 기록. 이미 값이 있으면(쿠키 재발급·비밀번호 변경 후 재로그인) 그대로 둬야
      // Absolute 모드의 기준점이 리셋되지 않는다.
      var onSigningIn = cookie.Events.OnSigningIn;
      cookie.Events.OnSigningIn = async context =>
      {
        await onSigningIn(context);
        if (!context.Properties.Items.ContainsKey(SessionStartKey))
        {
          context.Properties.Items[SessionStartKey] = DateTimeOffset.UtcNow.ToString("O");
        }
      };

      if (options.Mode == SessionTimeoutMode.Absolute)
      {
        // Identity 기본 핸들러(보안 스탬프 검증)를 먼저 실행한 뒤 절대 만료를 검사한다.
        // 기본 핸들러를 교체해 버리면 정지 계정의 세션이 끊기지 않는다.
        var onValidatePrincipal = cookie.Events.OnValidatePrincipal;
        cookie.Events.OnValidatePrincipal = async context =>
        {
          await onValidatePrincipal(context);
          if (context.Principal?.Identity?.IsAuthenticated != true)
          {
            return;   // 이미 거부된 세션
          }

          var start = ReadSessionStart(context.Properties);
          // 설정 적용 전에 발급된 쿠키에는 기준 시각이 없다 — 쿠키 자체 만료에 맡긴다
          if (start is null || DateTimeOffset.UtcNow - start.Value < options.Timeout)
          {
            return;
          }

          context.RejectPrincipal();
          await context.HttpContext.SignOutAsync(IdentityConstants.ApplicationScheme);
        };
      }
    });

    return services;
  }

  /// <summary>인증 속성에 기록된 로그인 시각 — 절대 만료·남은 시간 계산의 기준</summary>
  public static DateTimeOffset? ReadSessionStart(AuthenticationProperties? properties)
  {
    if (properties is null ||
        !properties.Items.TryGetValue(SessionStartKey, out var raw) ||
        string.IsNullOrEmpty(raw))
    {
      return null;
    }

    return DateTimeOffset.TryParse(
        raw, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var value)
        ? value
        : null;
  }
}
