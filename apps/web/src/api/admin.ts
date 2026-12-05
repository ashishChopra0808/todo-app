import {
  useMutation,
  useQuery,
  useQueryClient,
  useInfiniteQuery,
  type QueryClient,
} from '@tanstack/react-query';
import type {
  AdminGroupDto,
  AdminHomeDto,
  AdminMeDto,
  AdminReportDetailDto,
  AdminReportDto,
  AdminUserDetailDto,
  AdminUserSummaryDto,
  AuditListResponse,
  BackupCodesDto,
  CaseDetailDto,
  CaseListResponse,
  CaseStatus,
  CaseType,
  LegalHoldDto,
  LegalRequestDto,
  ReportPriority,
  StaffDto,
  StaffRole,
  TwoFactorSetupDto,
} from '@todo/shared';
import { ApiError, api, del, get, patch, post } from './client';

/** Admin data lives under ['admin', …]: never saved on the device (see persist.ts). */
export const adminKeys = {
  all: ['admin'] as const,
  me: ['admin', 'me'] as const,
  home: ['admin', 'home'] as const,
  reports: (q: Record<string, unknown>) => ['admin', 'reports', q] as const,
  report: (id: string) => ['admin', 'report', id] as const,
  cases: (q: Record<string, unknown>) => ['admin', 'cases', q] as const,
  case: (id: string) => ['admin', 'case', id] as const,
  users: (q: string) => ['admin', 'users', q] as const,
  user: (id: string) => ['admin', 'user', id] as const,
  group: (id: string) => ['admin', 'group', id] as const,
  legalList: (status: string) => ['admin', 'legal', status] as const,
  legal: (id: string) => ['admin', 'legal', 'one', id] as const,
  audit: (q: Record<string, unknown>) => ['admin', 'audit', q] as const,
  staff: ['admin', 'staff'] as const,
};

const qs = (q: Record<string, string | number | boolean | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q))
    if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

/** The admin session ended (idle, 8 hours, or locked elsewhere): drop admin data, ask again. */
export function onAdminError(qc: QueryClient, err: unknown) {
  if (
    err instanceof ApiError &&
    (err.code === 'admin_session_required' || err.code === 'two_factor_setup_required')
  ) {
    qc.removeQueries({ queryKey: adminKeys.all, predicate: (q) => q.queryKey[1] !== 'me' });
    void qc.invalidateQueries({ queryKey: adminKeys.me });
  }
}

const noRetry = (count: number, err: unknown) =>
  !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2;

/* ── Access ── */

export function useAdminMe() {
  return useQuery({
    queryKey: adminKeys.me,
    queryFn: () => get<AdminMeDto>('/api/v1/admin/me'),
    retry: false,
    staleTime: 30_000,
  });
}

export function useTwoFactorSetup() {
  return useMutation({ mutationFn: () => post<TwoFactorSetupDto>('/api/v1/admin/2fa/setup') });
}

export function useConfirmTwoFactor() {
  return useMutation({
    mutationFn: (code: string) => post<BackupCodesDto>('/api/v1/admin/2fa/confirm', { code }),
  });
}

export function useStartAdminSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => post<AdminMeDto>('/api/v1/admin/session', { code }),
    onSuccess: (me) => qc.setQueryData(adminKeys.me, me),
  });
}

export function useEndAdminSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => del<void>('/api/v1/admin/session'),
    onSettled: () => {
      qc.removeQueries({ queryKey: adminKeys.all, predicate: (q) => q.queryKey[1] !== 'me' });
      void qc.invalidateQueries({ queryKey: adminKeys.me });
    },
  });
}

export function useStepUp() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => post<{ stepUpUntil: string }>('/api/v1/admin/step-up', { code }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: adminKeys.me }),
  });
}

export function useRegenerateBackupCodes() {
  return useMutation({ mutationFn: () => post<BackupCodesDto>('/api/v1/admin/2fa/backup-codes') });
}

export function useAdminHome() {
  return useQuery({
    queryKey: adminKeys.home,
    queryFn: () => get<AdminHomeDto>('/api/v1/admin/home'),
    retry: noRetry,
    refetchInterval: 60_000,
  });
}

/* ── Reports ── */

export interface ReportFilters {
  status: 'open' | 'actioned' | 'dismissed';
  priority?: ReportPriority;
  overdue?: boolean;
}

export function useAdminReports(f: ReportFilters) {
  return useQuery({
    queryKey: adminKeys.reports({ ...f }),
    queryFn: () =>
      get<{ items: AdminReportDto[]; nextCursor: string | null }>(
        `/api/v1/admin/reports${qs({ status: f.status, priority: f.priority, overdue: f.overdue, limit: 100 })}`,
      ),
    retry: noRetry,
  });
}

export function useAdminReport(id: string | undefined) {
  return useQuery({
    queryKey: adminKeys.report(id ?? ''),
    queryFn: () => get<AdminReportDetailDto>(`/api/v1/admin/reports/${id}`),
    enabled: !!id,
    retry: noRetry,
  });
}

export function useResolveReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      ...body
    }: {
      id: string;
      action: 'remove' | 'dismiss';
      suspendOwner?: boolean;
      note?: string;
    }) => post<AdminReportDetailDto>(`/api/v1/admin/reports/${id}/resolve`, body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: adminKeys.all }),
  });
}

export function useRestoreContent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ type, id }: { type: 'task' | 'comment' | 'group'; id: string }) =>
      post<void>(`/api/v1/admin/content/${type}/${id}/restore`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: adminKeys.all }),
  });
}

/* ── Users and groups ── */

export function useAdminUserSearch(q: string) {
  return useQuery({
    queryKey: adminKeys.users(q),
    queryFn: () => get<AdminUserSummaryDto[]>(`/api/v1/admin/users${qs({ q })}`),
    enabled: q.trim().length >= 3,
    retry: noRetry,
  });
}

export function useAdminUser(id: string) {
  return useQuery({
    queryKey: adminKeys.user(id),
    queryFn: () => get<AdminUserDetailDto>(`/api/v1/admin/users/${id}`),
    retry: noRetry,
  });
}

export function useUserAction(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      a:
        | { kind: 'unlock' | 'revoke-sessions' | 'resend-verification' | 'unsuspend' }
        | { kind: 'suspend'; reason: string },
    ) =>
      post<unknown>(
        `/api/v1/admin/users/${id}/${a.kind}`,
        a.kind === 'suspend' ? { reason: a.reason } : {},
      ),
    onSuccess: () => void qc.invalidateQueries({ queryKey: adminKeys.all }),
  });
}

export function useRevealUser(id: string) {
  return useMutation({
    mutationFn: () =>
      post<{ email: string | null; phoneNumber: string | null }>(
        `/api/v1/admin/users/${id}/reveal`,
      ),
  });
}

export function useAdminGroup(id: string) {
  return useQuery({
    queryKey: adminKeys.group(id),
    queryFn: () => get<AdminGroupDto>(`/api/v1/admin/groups/${id}`),
    retry: noRetry,
  });
}

/* ── Cases ── */

export interface CaseFilters {
  status: 'open' | 'closed';
  type?: CaseType;
  assignee?: 'me' | 'none';
  overdue?: boolean;
}

export function useAdminCases(f: CaseFilters) {
  return useInfiniteQuery({
    queryKey: adminKeys.cases({ ...f }),
    queryFn: ({ pageParam }) =>
      get<CaseListResponse>(`/api/v1/admin/cases${qs({ ...f, cursor: pageParam, limit: 50 })}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: noRetry,
  });
}

export function useAdminCase(id: string) {
  return useQuery({
    queryKey: adminKeys.case(id),
    queryFn: () => get<CaseDetailDto>(`/api/v1/admin/cases/${id}`),
    retry: noRetry,
  });
}

export interface NewCaseInput {
  type: CaseType;
  source: 'email' | 'other';
  summary: string;
  requesterUserId?: string;
  requesterEmail?: string;
  requesterPhone?: string;
  requesterName?: string;
  requesterLocale: 'en' | 'hi';
  receivedAt?: string;
  links: Array<{ targetType: string; targetId: string }>;
}

export function useCreateCase() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: NewCaseInput) => post<CaseDetailDto>('/api/v1/admin/cases', input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: adminKeys.all }),
  });
}

export function useCaseAction(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      a:
        | {
            kind: 'update';
            body: { status?: CaseStatus; assignedTo?: string | null; resolution?: string | null };
          }
        | { kind: 'note'; body: { body: string } }
        | { kind: 'reply'; body: { body: string; status?: CaseStatus } }
        | { kind: 'link'; body: { targetType: string; targetId: string } },
    ) =>
      a.kind === 'update'
        ? patch<CaseDetailDto>(`/api/v1/admin/cases/${id}`, a.body)
        : post<CaseDetailDto>(
            `/api/v1/admin/cases/${id}/${a.kind === 'note' ? 'notes' : a.kind === 'reply' ? 'reply' : 'links'}`,
            a.body,
          ),
    onSuccess: (data) => {
      qc.setQueryData(adminKeys.case(id), data);
      void qc.invalidateQueries({ queryKey: ['admin', 'cases'] });
      void qc.invalidateQueries({ queryKey: adminKeys.home });
    },
  });
}

/* ── Legal ── */

export function useLegalList(status: 'active' | 'fulfilled' | 'rejected' | 'closed') {
  return useQuery({
    queryKey: adminKeys.legalList(status),
    queryFn: () =>
      get<{ items: LegalRequestDto[]; nextCursor: string | null }>(
        `/api/v1/admin/legal-requests${qs({ status, limit: 100 })}`,
      ),
    retry: noRetry,
  });
}

export function useLegalRequest(id: string) {
  return useQuery({
    queryKey: adminKeys.legal(id),
    queryFn: () => get<LegalRequestDto>(`/api/v1/admin/legal-requests/${id}`),
    retry: noRetry,
  });
}

export interface NewLegalInput {
  agency: string;
  agencyReference: string;
  legalBasis: string;
  receivedAt: string;
  dueAt?: string | null;
  scope: {
    userIds: string[];
    deletedAccountIds: string[];
    groupIds: string[];
    from?: string | null;
    to?: string | null;
    includeContent: boolean;
  };
  notes?: string;
}

export function useCreateLegal() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: NewLegalInput) =>
      post<LegalRequestDto>('/api/v1/admin/legal-requests', input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'legal'] }),
  });
}

export function useLegalAction(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      a:
        | {
            kind: 'update';
            body: { status?: string; notes?: string | null; dueAt?: string | null };
          }
        | { kind: 'hold'; body: { targetType: string; targetId: string } }
        | { kind: 'release'; holdId: string },
    ): Promise<unknown> =>
      a.kind === 'update'
        ? patch<LegalRequestDto>(`/api/v1/admin/legal-requests/${id}`, a.body)
        : a.kind === 'hold'
          ? post<LegalHoldDto>('/api/v1/admin/legal-holds', { legalRequestId: id, ...a.body })
          : del<LegalHoldDto>(`/api/v1/admin/legal-holds/${a.holdId}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'legal'] }),
  });
}

export function useLegalReveal(id: string) {
  return useMutation({
    mutationFn: () => post<Record<string, unknown>>(`/api/v1/admin/legal-requests/${id}/reveal`),
  });
}

/** Downloads a file the API sends as an attachment (POST, so it carries the CSRF origin check). */
export async function downloadFile(path: string, body: unknown, fallbackName: string) {
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as {
      error?: { code: string; message: string };
    } | null;
    throw new ApiError(
      res.status,
      (data?.error?.code ?? 'internal') as never,
      data?.error?.message ?? '',
    );
  }
  const name =
    /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/* ── Audit ── */

export interface AuditFilters {
  action?: string;
  actor?: string;
  targetType?: string;
  targetId?: string;
  from?: string;
  to?: string;
}

export function useAudit(f: AuditFilters) {
  return useInfiniteQuery({
    queryKey: adminKeys.audit({ ...f }),
    queryFn: ({ pageParam }) =>
      get<AuditListResponse>(`/api/v1/admin/audit${qs({ ...f, cursor: pageParam, limit: 100 })}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: noRetry,
  });
}

/* ── Staff ── */

export function useStaff(enabled: boolean) {
  return useQuery({
    queryKey: adminKeys.staff,
    queryFn: () => get<StaffDto[]>('/api/v1/admin/staff'),
    enabled,
    retry: noRetry,
  });
}

export function useStaffAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      a: { kind: 'grant'; email: string; role: StaffRole } | { kind: 'revoke'; userId: string },
    ): Promise<StaffDto | void> =>
      a.kind === 'grant'
        ? api<StaffDto>('POST', '/api/v1/admin/staff', { email: a.email, role: a.role })
        : del<void>(`/api/v1/admin/staff/${a.userId}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: adminKeys.staff }),
  });
}
