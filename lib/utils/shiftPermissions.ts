import { isAdminReviewableSwapStatus } from './shiftSwapWorkflow.ts';

export function canManageShiftTemplates(role: string | null | undefined): boolean {
  return role === 'super_admin';
}

export function isDirectReportOf(params: {
  managerId: string | null | undefined;
  employeeId: string | null | undefined;
  employeeManagerId?: string | null;
}): boolean {
  if (!params.managerId || !params.employeeId) return false;
  if (params.employeeId === params.managerId) return false;
  return params.employeeManagerId === params.managerId;
}

export function isManagerTeamMember(params: {
  managerId: string | null | undefined;
  personId: string | null | undefined;
  personManagerId?: string | null;
}): boolean {
  if (!params.managerId || !params.personId) return false;
  return params.personId === params.managerId || params.personManagerId === params.managerId;
}

export function canEditWeeklyRosterAssignment(params: {
  role: string | null | undefined;
  actorId: string | null | undefined;
  targetUserId: string | null | undefined;
  targetManagerId?: string | null;
}): boolean {
  if (params.role === 'super_admin') return Boolean(params.targetUserId);
  if (params.role !== 'manager') return false;
  return isDirectReportOf({
    managerId: params.actorId,
    employeeId: params.targetUserId,
    employeeManagerId: params.targetManagerId,
  });
}

export function isInTeamShiftSwap(params: {
  managerId: string | null | undefined;
  requesterId: string | null | undefined;
  requesterManagerId?: string | null;
  targetUserId: string | null | undefined;
  targetManagerId?: string | null;
}): boolean {
  return (
    isManagerTeamMember({
      managerId: params.managerId,
      personId: params.requesterId,
      personManagerId: params.requesterManagerId,
    }) &&
    isManagerTeamMember({
      managerId: params.managerId,
      personId: params.targetUserId,
      personManagerId: params.targetManagerId,
    })
  );
}

export function swapInvolvesDirectReport(params: {
  managerId: string | null | undefined;
  requesterId: string | null | undefined;
  requesterManagerId?: string | null;
  targetUserId: string | null | undefined;
  targetManagerId?: string | null;
}): boolean {
  return (
    isDirectReportOf({
      managerId: params.managerId,
      employeeId: params.requesterId,
      employeeManagerId: params.requesterManagerId,
    }) ||
    isDirectReportOf({
      managerId: params.managerId,
      employeeId: params.targetUserId,
      employeeManagerId: params.targetManagerId,
    })
  );
}

export function canReviewShiftSwap(params: {
  role: string | null | undefined;
  status: string | null | undefined;
  actorId?: string | null;
  requesterId?: string | null;
  requesterManagerId?: string | null;
  targetUserId?: string | null;
  targetManagerId?: string | null;
}): boolean {
  if (params.role === 'super_admin') {
    return isAdminReviewableSwapStatus(params.status) || params.status === 'pending_peer';
  }
  if (params.role !== 'manager') return false;
  if (!isAdminReviewableSwapStatus(params.status)) return false;
  return isInTeamShiftSwap({
    managerId: params.actorId,
    requesterId: params.requesterId,
    requesterManagerId: params.requesterManagerId,
    targetUserId: params.targetUserId,
    targetManagerId: params.targetManagerId,
  });
}

export function swapRequiresSuperAdminApproval(params: {
  role: string | null | undefined;
  status: string | null | undefined;
  actorId?: string | null;
  requesterId?: string | null;
  requesterManagerId?: string | null;
  targetUserId?: string | null;
  targetManagerId?: string | null;
}): boolean {
  if (params.role !== 'manager') return false;
  if (!isAdminReviewableSwapStatus(params.status) && params.status !== 'pending_peer') return false;
  return !isInTeamShiftSwap({
    managerId: params.actorId,
    requesterId: params.requesterId,
    requesterManagerId: params.requesterManagerId,
    targetUserId: params.targetUserId,
    targetManagerId: params.targetManagerId,
  });
}
