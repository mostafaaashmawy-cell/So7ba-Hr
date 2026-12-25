export type ShiftSwapStatus =
  | 'pending'
  | 'pending_peer'
  | 'pending_admin'
  | 'declined_by_peer'
  | 'approved'
  | 'rejected';

export const OPEN_SWAP_STATUSES: ShiftSwapStatus[] = ['pending', 'pending_peer', 'pending_admin'];
export const ADMIN_REVIEWABLE_SWAP_STATUSES: ShiftSwapStatus[] = ['pending_admin', 'pending'];

export function isAdminReviewableSwapStatus(status: string | null | undefined): boolean {
  return status === 'pending_admin' || status === 'pending';
}

export function isPeerReviewableSwapStatus(status: string | null | undefined): boolean {
  return status === 'pending_peer';
}

export function nextPeerSwapStatus(accept: boolean): ShiftSwapStatus {
  return accept ? 'pending_admin' : 'declined_by_peer';
}

export function canPeerRespond(params: {
  actorId: string;
  targetUserId: string;
  status: string;
}): boolean {
  return params.actorId === params.targetUserId && isPeerReviewableSwapStatus(params.status);
}

export function canAdminReview(params: { role: string; status: string }): boolean {
  if (params.role === 'super_admin') {
    return isAdminReviewableSwapStatus(params.status) || params.status === 'pending_peer';
  }
  if (params.role === 'manager') {
    return isAdminReviewableSwapStatus(params.status);
  }
  return false;
}

export function swapStatusLabel(status: string, isRtl: boolean): string {
  switch (status) {
    case 'pending_peer':
      return isRtl ? 'بانتظار رد الزميل' : 'Awaiting colleague';
    case 'pending_admin':
    case 'pending':
      return isRtl ? 'بانتظار اعتماد المدير أو المشرف' : 'Awaiting manager or admin';
    case 'declined_by_peer':
      return isRtl ? 'رفضه الزميل' : 'Declined by colleague';
    case 'approved':
      return isRtl ? 'معتمد' : 'Approved';
    case 'rejected':
      return isRtl ? 'مرفوض' : 'Rejected';
    default:
      return status;
  }
}
