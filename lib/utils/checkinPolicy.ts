export interface CheckinSessionLike {
  date?: string | null;
  check_in_time?: string | null;
  check_out_time?: string | null;
}

export function sessionDateIso(session: CheckinSessionLike): string | null {
  if (session.date) return session.date.slice(0, 10);
  if (session.check_in_time) return session.check_in_time.slice(0, 10);
  return null;
}

export function hasCompletedSessionOnDate(
  sessions: CheckinSessionLike[],
  dateIso: string
): boolean {
  return sessions.some((session) => {
    const sessionDate = sessionDateIso(session);
    return sessionDate === dateIso && Boolean(session.check_in_time) && Boolean(session.check_out_time);
  });
}

export function hasOpenSession(sessions: CheckinSessionLike[]): boolean {
  return sessions.some((session) => Boolean(session.check_in_time) && !session.check_out_time);
}

export function evaluateSameDayCheckinPolicy(params: {
  allowMultipleCheckinsPerDay: boolean;
  sessions: CheckinSessionLike[];
  todayIso: string;
}): { allowed: boolean; reason: 'ok' | 'open_session' | 'same_day_completed' } {
  if (hasOpenSession(params.sessions)) {
    return { allowed: false, reason: 'open_session' };
  }
  if (
    !params.allowMultipleCheckinsPerDay &&
    hasCompletedSessionOnDate(params.sessions, params.todayIso)
  ) {
    return { allowed: false, reason: 'same_day_completed' };
  }
  return { allowed: true, reason: 'ok' };
}

export function sameDayCheckinBlockedMessage(isRtl: boolean): string {
  return isRtl
    ? 'تم إكمال حضور وانصراف اليوم بالفعل. سياسة الشركة لا تسمح بتسجيل حضور إضافي في نفس اليوم. راجع المسؤول إذا احتجت استثناء.'
    : 'Today already has a completed check-in and check-out. Company policy does not allow another check-in on the same day. Contact your admin if you need an exception.';
}
