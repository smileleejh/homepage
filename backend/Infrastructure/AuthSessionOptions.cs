namespace backend.Infrastructure;

/// <summary>자동 로그아웃 만료 기준</summary>
public enum SessionTimeoutMode
{
  /// <summary>무활동 기준 — 사용자 활동이 있으면 만료 시각이 뒤로 밀린다</summary>
  Idle,

  /// <summary>로그인 시각 기준 — 활동과 무관하게 정해진 시간이 지나면 만료된다</summary>
  Absolute,
}

/// <summary>
/// 로그인 세션 자동 로그아웃 설정 (appsettings의 <c>Auth:Session</c>).
/// 최종 강제는 서버의 인증 쿠키 만료이고, 프론트 타이머는 같은 값을 내려받아 화면을 정리한다.
/// </summary>
public class AuthSessionOptions
{
  public const string SectionName = "Auth:Session";

  /// <summary>설정 실수로 세션이 곧바로 끊기거나 사실상 무제한이 되지 않도록 두는 한도(분)</summary>
  public const int MinTimeoutMinutes = 1;
  public const int MaxTimeoutMinutes = 14 * 24 * 60;   // Identity 기본 만료(14일)

  /// <summary>자동 로그아웃 사용 여부 — false면 Identity 기본 만료(14일)를 그대로 쓴다</summary>
  public bool Enabled { get; set; } = true;

  /// <summary>만료까지의 시간(분)</summary>
  public int TimeoutMinutes { get; set; } = 30;

  /// <summary>만료 기준 — Idle(무활동) / Absolute(로그인 후 고정)</summary>
  public SessionTimeoutMode Mode { get; set; } = SessionTimeoutMode.Idle;

  /// <summary>만료 몇 초 전에 경고를 띄울지 — 0이면 경고 없이 곧바로 로그아웃한다</summary>
  public int WarningSeconds { get; set; } = 60;

  /// <summary>한도 안으로 보정한 만료 시간</summary>
  public TimeSpan Timeout =>
      TimeSpan.FromMinutes(Math.Clamp(TimeoutMinutes, MinTimeoutMinutes, MaxTimeoutMinutes));

  /// <summary>
  /// 한도 안으로 보정한 경고 시간.
  /// 만료의 절반을 넘기면 로그인 직후부터 경고가 떠 있게 되므로 절반으로 잘라낸다.
  /// </summary>
  public int EffectiveWarningSeconds =>
      Math.Clamp(WarningSeconds, 0, (int)(Timeout.TotalSeconds / 2));
}
