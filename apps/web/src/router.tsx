import { onlineManager, type QueryClient } from '@tanstack/react-query';
import {
  Outlet,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  useRouterState,
  lazyRouteComponent,
  redirect,
} from '@tanstack/react-router';
import { ApiError } from './api/client';
import {
  TODAY_PARAMS,
  countsOptions,
  groupsOptions,
  meQuery,
  taskListOptions,
  taskPagesOptions,
} from './api/queries';
import { AppShell } from './components/AppShell';
import { UpdatePrompt } from './components/UpdatePrompt';
import { ErrorPage, NotFoundPage } from './routes/misc';
import type { GroupSearch } from './routes/groups';
import type { TasksSearch } from './routes/tasks-params';
import { tasksParams } from './routes/tasks-params';

// Each screen is its own chunk, loaded on first visit (and preloaded on hover/touch of a link).
const auth = () => import('./routes/auth');
const SignInPage = lazyRouteComponent(auth, 'SignInPage');
const SignUpPage = lazyRouteComponent(auth, 'SignUpPage');
const VerifyPage = lazyRouteComponent(auth, 'VerifyPage');
const ForgotPage = lazyRouteComponent(auth, 'ForgotPage');
const ResetPage = lazyRouteComponent(auth, 'ResetPage');
const SuspendedPage = lazyRouteComponent(auth, 'SuspendedPage');
const LegalPage = lazyRouteComponent(() => import('./routes/misc'), 'LegalPage');
const WelcomePage = lazyRouteComponent(() => import('./routes/misc'), 'WelcomePage');
const TodayPage = lazyRouteComponent(() => import('./routes/today'), 'TodayPage');
const TasksPage = lazyRouteComponent(() => import('./routes/tasks'), 'TasksPage');
const NewTaskPage = lazyRouteComponent(() => import('./routes/task-form'), 'NewTaskPage');
const EditTaskPage = lazyRouteComponent(() => import('./routes/task-form'), 'EditTaskPage');
const TaskDetailPage = lazyRouteComponent(() => import('./routes/task-detail'), 'TaskDetailPage');
const SettingsPage = lazyRouteComponent(() => import('./routes/settings'), 'SettingsPage');
const GroupsPage = lazyRouteComponent(() => import('./routes/groups'), 'GroupsPage');
const GroupPage = lazyRouteComponent(() => import('./routes/groups'), 'GroupPage');
const GroupSettingsPage = lazyRouteComponent(
  () => import('./routes/group-settings'),
  'GroupSettingsPage',
);
const JoinPage = lazyRouteComponent(() => import('./routes/join'), 'JoinPage');
// Admin area: its own chunks (never precached; see vite.config.ts), loaded only by staff.
const adminChunk = () => import('./routes/admin');
const AdminLayout = lazyRouteComponent(adminChunk, 'AdminLayout');
const AdminHomePage = lazyRouteComponent(adminChunk, 'AdminHomePage');
const AdminReportsPage = lazyRouteComponent(
  () => import('./routes/admin-reports'),
  'AdminReportsPage',
);
const adminCasesChunk = () => import('./routes/admin-cases');
const AdminCasesPage = lazyRouteComponent(adminCasesChunk, 'AdminCasesPage');
const AdminCasePage = lazyRouteComponent(adminCasesChunk, 'AdminCasePage');
const AdminNewCasePage = lazyRouteComponent(adminCasesChunk, 'AdminNewCasePage');
const adminUsersChunk = () => import('./routes/admin-users');
const AdminUsersPage = lazyRouteComponent(adminUsersChunk, 'AdminUsersPage');
const AdminUserPage = lazyRouteComponent(adminUsersChunk, 'AdminUserPage');
const AdminGroupPage = lazyRouteComponent(adminUsersChunk, 'AdminGroupPage');
const adminLegalChunk = () => import('./routes/admin-legal');
const AdminLegalPage = lazyRouteComponent(adminLegalChunk, 'AdminLegalPage');
const AdminNewLegalPage = lazyRouteComponent(adminLegalChunk, 'AdminNewLegalPage');
const AdminLegalDetailPage = lazyRouteComponent(adminLegalChunk, 'AdminLegalDetailPage');
const AdminAuditPage = lazyRouteComponent(() => import('./routes/admin-audit'), 'AdminAuditPage');
const AdminStaffPage = lazyRouteComponent(() => import('./routes/admin-staff'), 'AdminStaffPage');
const requestsChunk = () => import('./routes/requests');
const RequestsPage = lazyRouteComponent(requestsChunk, 'RequestsPage');
const NewRequestPage = lazyRouteComponent(requestsChunk, 'NewRequestPage');
const RequestPage = lazyRouteComponent(requestsChunk, 'RequestPage');
const VoiceTaskPage = lazyRouteComponent(() => import('./routes/task-form'), 'VoiceTaskPage');
const InboxPage = lazyRouteComponent(() => import('./routes/inbox'), 'InboxPage');
const SimpleHomePage = lazyRouteComponent(() => import('./routes/simple'), 'SimpleHomePage');
const SimplePersonPage = lazyRouteComponent(() => import('./routes/simple'), 'SimplePersonPage');
const SimpleTaskPage = lazyRouteComponent(() => import('./routes/simple'), 'SimpleTaskPage');
const SimpleGroupPage = lazyRouteComponent(() => import('./routes/simple'), 'SimpleGroupPage');

interface Ctx {
  queryClient: QueryClient;
}

const str = (v: unknown) => (typeof v === 'string' && v.length <= 300 ? v : undefined);
const channel = (v: unknown) => (v === 'phone' ? 'phone' : 'email') as 'email' | 'phone';

/** Shows a bar while the next page waits on the server (e.g. a slow sign-in check). */
function RouteProgress() {
  const loading = useRouterState({ select: (s) => s.status === 'pending' });
  return loading ? <div className="route-progress" aria-hidden="true" /> : null;
}

const rootRoute = createRootRouteWithContext<Ctx>()({
  component: () => (
    <>
      <RouteProgress />
      <Outlet />
      <UpdatePrompt />
    </>
  ),
  notFoundComponent: NotFoundPage,
  errorComponent: ({ reset }) => <ErrorPage reset={reset} />,
});

/** Public pages that bounce signed-in users to Today. */
const guestRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'guest',
  beforeLoad: async ({ context }) => {
    // Offline the server can't be asked (the question would wait for the connection): go by
    // the profile saved on this device.
    if (!onlineManager.isOnline()) {
      if (context.queryClient.getQueryData(meQuery.queryKey)) throw redirect({ to: '/today' });
      return;
    }
    // The server said "signed out" moments ago (e.g. on an invite page): believe it. Asking
    // again made Log in / Create an account wait a whole round trip, which on a phone looked
    // like the tap did nothing. A wrong guess here only shows the sign-in page.
    const state = context.queryClient.getQueryState(meQuery.queryKey);
    if (
      state?.status === 'error' &&
      state.error instanceof ApiError &&
      state.error.status === 401 &&
      Date.now() - state.errorUpdatedAt < SIGNED_OUT_FRESH_MS
    )
      return;
    // Ask the server, not the copy saved for offline use: it may be from a session that ended.
    // Don't let a slow answer hold the page back: past a few seconds, show the page anyway.
    const me = await Promise.race([
      context.queryClient.fetchQuery({ ...meQuery, staleTime: 0 }).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), GUEST_CHECK_TIMEOUT_MS)),
    ]);
    if (me) throw redirect({ to: '/today' });
  },
});

const SIGNED_OUT_FRESH_MS = 60_000;
const GUEST_CHECK_TIMEOUT_MS = 2_500;

/** Everything that needs a verified, non-suspended user. The API enforces this too. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  component: AppShell,
  // A loader (not beforeLoad) so the profile check runs in parallel with the screens' own
  // data loaders — the task list doesn't wait for it. The API enforces sign-in on every call anyway.
  loader: async ({ context, location }) => {
    const saved = context.queryClient.getQueryData(meQuery.queryKey);
    // Offline: the profile saved on this device is enough to open the app (the server checks
    // again once the connection is back). Never signed in here → Log in.
    if (!onlineManager.isOnline()) {
      if (saved) return;
      throw redirect({ to: '/sign-in', search: { redirect: location.href } });
    }
    try {
      await context.queryClient.ensureQueryData(meQuery);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'account_suspended')
        throw redirect({ to: '/suspended' });
      if (err instanceof ApiError && (err.status === 401 || err.code === 'not_verified')) {
        throw redirect({ to: '/sign-in', search: { redirect: location.href } });
      }
      // The connection dropped (or the server is unreachable): carry on with the saved copy.
      if (err instanceof ApiError && err.code === 'network' && saved) return;
      throw err;
    }
  },
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/today' });
  },
});

const signIn = createRoute({
  getParentRoute: () => guestRoute,
  path: '/sign-in',
  validateSearch: (
    s: Record<string, unknown>,
  ): { redirect?: string; reset?: string; error?: string; deleted?: string } => ({
    redirect: str(s.redirect),
    reset: str(s.reset),
    error: str(s.error),
    deleted: str(s.deleted),
  }),
  component: SignInPage,
});
const signUp = createRoute({
  getParentRoute: () => guestRoute,
  path: '/sign-up',
  component: SignUpPage,
});
const verify = createRoute({
  getParentRoute: () => guestRoute,
  path: '/verify',
  validateSearch: (
    s: Record<string, unknown>,
  ): { channel: 'email' | 'phone'; target?: string; purpose?: string } => ({
    channel: channel(s.channel),
    // Old links only: the address is moved to session storage and dropped from the URL.
    target: str(s.target),
    purpose: str(s.purpose),
  }),
  component: VerifyPage,
});
const forgot = createRoute({
  getParentRoute: () => guestRoute,
  path: '/forgot',
  component: ForgotPage,
});
const reset = createRoute({
  getParentRoute: () => guestRoute,
  path: '/reset',
  validateSearch: (
    s: Record<string, unknown>,
  ): { channel: 'email' | 'phone'; target?: string } => ({
    channel: channel(s.channel),
    target: str(s.target),
  }),
  component: ResetPage,
});
const suspended = createRoute({
  getParentRoute: () => rootRoute,
  path: '/suspended',
  component: SuspendedPage,
});
const legal = createRoute({
  getParentRoute: () => rootRoute,
  path: '/legal/$page',
  component: LegalPage,
});

// Short addresses people (and app stores) expect: /privacy, /terms, /grievance.
const legalShort = (page: 'privacy' | 'terms' | 'grievance') =>
  createRoute({
    getParentRoute: () => rootRoute,
    path: `/${page}`,
    beforeLoad: () => {
      throw redirect({ to: '/legal/$page', params: { page }, replace: true });
    },
  });
const privacyShort = legalShort('privacy');
const termsShort = legalShort('terms');
const grievanceShort = legalShort('grievance');

const today = createRoute({
  getParentRoute: () => appRoute,
  path: '/today',
  validateSearch: (s: Record<string, unknown>): { task?: string } => ({ task: str(s.task) }),
  // Start fetching while the screen's code downloads (not awaited, so navigation is instant).
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(taskListOptions(TODAY_PARAMS));
    void context.queryClient.prefetchQuery(countsOptions);
    void context.queryClient.prefetchQuery(groupsOptions);
  },
  component: TodayPage,
});
const tasks = createRoute({
  getParentRoute: () => appRoute,
  path: '/tasks',
  validateSearch: (s: Record<string, unknown>): TasksSearch => ({
    tab:
      s.tab === 'overdue' || s.tab === 'completed' || s.tab === 'assigned_by_me'
        ? s.tab
        : undefined,
    group: str(s.group),
    assignee: str(s.assignee),
    q: str(s.q),
    status: str(s.status),
    priority: str(s.priority),
    dueFrom: str(s.dueFrom),
    dueTo: str(s.dueTo),
    focus: str(s.focus),
    task: str(s.task),
  }),
  loaderDeps: ({ search }) => ({ search }),
  loader: ({ context, deps }) => {
    const p = tasksParams(deps.search);
    void context.queryClient.prefetchInfiniteQuery(
      taskPagesOptions({ ...p, status: [...p.status], priority: [...p.priority] }),
    );
    void context.queryClient.prefetchQuery(countsOptions);
  },
  component: TasksPage,
});
const newTask = createRoute({
  getParentRoute: () => appRoute,
  path: '/tasks/new',
  validateSearch: (s: Record<string, unknown>): { group?: string } => ({ group: str(s.group) }),
  loader: ({ context }) => void context.queryClient.prefetchQuery(groupsOptions),
  component: NewTaskPage,
});
const taskDetail = createRoute({
  getParentRoute: () => appRoute,
  path: '/tasks/$id',
  component: TaskDetailPage,
});
const editTask = createRoute({
  getParentRoute: () => appRoute,
  path: '/tasks/$id/edit',
  component: EditTaskPage,
});
const settings = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings',
  component: SettingsPage,
});
const voiceTask = createRoute({
  getParentRoute: () => appRoute,
  path: '/tasks/voice',
  validateSearch: (s: Record<string, unknown>): { group?: string } => ({ group: str(s.group) }),
  component: VoiceTaskPage,
});
const inbox = createRoute({ getParentRoute: () => appRoute, path: '/inbox', component: InboxPage });
const simpleHome = createRoute({
  getParentRoute: () => appRoute,
  path: '/simple',
  component: SimpleHomePage,
});
const simplePerson = createRoute({
  getParentRoute: () => appRoute,
  path: '/simple/person/$id',
  component: SimplePersonPage,
});
const simpleGroup = createRoute({
  getParentRoute: () => appRoute,
  path: '/simple/group/$id',
  component: SimpleGroupPage,
});
const simpleTask = createRoute({
  getParentRoute: () => appRoute,
  path: '/simple/task/$id',
  component: SimpleTaskPage,
});
const groupsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/groups',
  loader: ({ context }) => void context.queryClient.prefetchQuery(groupsOptions),
  component: GroupsPage,
});
const group = createRoute({
  getParentRoute: () => appRoute,
  path: '/groups/$id',
  validateSearch: (s: Record<string, unknown>): GroupSearch => ({
    who: s.who === 'mine' || s.who === 'unassigned' ? s.who : undefined,
    done: s.done === '1' ? '1' : undefined,
    invite: s.invite === '1' ? '1' : undefined,
    task: str(s.task),
  }),
  component: GroupPage,
});
const groupSettings = createRoute({
  getParentRoute: () => appRoute,
  path: '/groups/$id/settings',
  component: GroupSettingsPage,
});
const adminRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/admin',
  component: AdminLayout,
});
const adminHome = createRoute({
  getParentRoute: () => adminRoute,
  path: '/',
  component: AdminHomePage,
});
const adminReports = createRoute({
  getParentRoute: () => adminRoute,
  path: '/reports',
  validateSearch: (
    s: Record<string, unknown>,
  ): { status?: string; report?: string; priority?: string; overdue?: string } => ({
    status: str(s.status),
    report: str(s.report),
    priority: str(s.priority),
    overdue: str(s.overdue),
  }),
  component: AdminReportsPage,
});
const adminCases = createRoute({
  getParentRoute: () => adminRoute,
  path: '/cases',
  validateSearch: (s: Record<string, unknown>): { view?: string; type?: string } => ({
    view: str(s.view),
    type: str(s.type),
  }),
  component: AdminCasesPage,
});
const adminNewCase = createRoute({
  getParentRoute: () => adminRoute,
  path: '/cases/new',
  validateSearch: (s: Record<string, unknown>): { report?: string } => ({ report: str(s.report) }),
  component: AdminNewCasePage,
});
const adminCase = createRoute({
  getParentRoute: () => adminRoute,
  path: '/cases/$id',
  component: AdminCasePage,
});
const adminUsers = createRoute({
  getParentRoute: () => adminRoute,
  path: '/users',
  validateSearch: (s: Record<string, unknown>): { q?: string } => ({ q: str(s.q) }),
  component: AdminUsersPage,
});
const adminUser = createRoute({
  getParentRoute: () => adminRoute,
  path: '/users/$id',
  component: AdminUserPage,
});
const adminGroup = createRoute({
  getParentRoute: () => adminRoute,
  path: '/groups/$id',
  component: AdminGroupPage,
});
const adminLegal = createRoute({
  getParentRoute: () => adminRoute,
  path: '/legal',
  validateSearch: (s: Record<string, unknown>): { status?: string } => ({ status: str(s.status) }),
  component: AdminLegalPage,
});
const adminNewLegal = createRoute({
  getParentRoute: () => adminRoute,
  path: '/legal/new',
  component: AdminNewLegalPage,
});
const adminLegalOne = createRoute({
  getParentRoute: () => adminRoute,
  path: '/legal/$id',
  component: AdminLegalDetailPage,
});
const adminAudit = createRoute({
  getParentRoute: () => adminRoute,
  path: '/audit',
  validateSearch: (
    s: Record<string, unknown>,
  ): {
    action?: string;
    actor?: string;
    targetType?: string;
    targetId?: string;
    from?: string;
    to?: string;
  } => ({
    action: str(s.action),
    actor: str(s.actor),
    targetType: str(s.targetType),
    targetId: str(s.targetId),
    from: str(s.from),
    to: str(s.to),
  }),
  component: AdminAuditPage,
});
const adminStaff = createRoute({
  getParentRoute: () => adminRoute,
  path: '/staff',
  component: AdminStaffPage,
});
const adminTree = adminRoute.addChildren([
  adminHome,
  adminReports,
  adminCases,
  adminNewCase,
  adminCase,
  adminUsers,
  adminUser,
  adminGroup,
  adminLegal,
  adminNewLegal,
  adminLegalOne,
  adminAudit,
  adminStaff,
]);

const requestsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/requests',
  component: RequestsPage,
});
const newRequest = createRoute({
  getParentRoute: () => appRoute,
  path: '/requests/new',
  validateSearch: (s: Record<string, unknown>): { about?: string } => ({ about: str(s.about) }),
  component: NewRequestPage,
});
const requestDetail = createRoute({
  getParentRoute: () => appRoute,
  path: '/requests/$ref',
  component: RequestPage,
});
/** Invite links. Works signed out (shows the group and asks to log in or sign up). */
const join = createRoute({
  getParentRoute: () => rootRoute,
  path: '/join/$code',
  component: JoinPage,
});
const welcome = createRoute({
  getParentRoute: () => appRoute,
  path: '/welcome',
  component: WelcomePage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  privacyShort,
  termsShort,
  grievanceShort,
  guestRoute.addChildren([signIn, signUp, verify, forgot, reset]),
  appRoute.addChildren([
    today,
    tasks,
    newTask,
    voiceTask,
    inbox,
    simpleHome,
    simplePerson,
    simpleGroup,
    simpleTask,
    taskDetail,
    editTask,
    settings,
    groupsRoute,
    group,
    groupSettings,
    adminTree,
    requestsRoute,
    newRequest,
    requestDetail,
    welcome,
  ]),
  suspended,
  legal,
  join,
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: 'intent',
    scrollRestoration: true,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
