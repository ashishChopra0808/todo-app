/**
 * Beta metrics, one row per week (Monday, IST), for the last 8 weeks.
 *
 *   DATABASE_URL=<read-only URL> pnpm --filter @todo/api metrics
 *
 * Read-only: SELECT queries only. Demo accounts (@todo.test) are left out.
 *
 * "Active" = created a task, changed one (status, assignee, edits) or commented that week.
 *   people      active people
 *   groups      groups where at least 2 different members were active (real sharing)
 *   tasks/pp    tasks created per active person
 *   voice       share of new tasks recorded by voice
 *   done        share of that week's new tasks that are done now
 *   new         sign-ups that week
 *   day-7       share of those sign-ups active again 7–13 days after signing up
 *               (blank until 14 days have passed)
 */
import pg from 'pg';

const WEEKS = 8;
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Set DATABASE_URL (a read-only connection is best).');
  process.exit(1);
}

const SQL = /* sql */ `
WITH real_users AS (
  SELECT id, created_at FROM users
  WHERE email NOT LIKE '%@todo.test' AND suspended_at IS NULL
),
events AS (
  SELECT t.created_by AS user_id, t.group_id, t.created_at AS at FROM tasks t
  UNION ALL
  SELECT a.actor_id, t.group_id, a.created_at FROM task_activity a JOIN tasks t ON t.id = a.task_id
  UNION ALL
  SELECT c.author_id, t.group_id, c.created_at FROM comments c JOIN tasks t ON t.id = c.task_id
),
real_events AS (
  SELECT e.* FROM events e JOIN real_users u ON u.id = e.user_id
),
weeks AS (
  SELECT generate_series(
    date_trunc('week', (now() AT TIME ZONE 'Asia/Kolkata')) - interval '${WEEKS - 1} weeks',
    date_trunc('week', (now() AT TIME ZONE 'Asia/Kolkata')),
    interval '1 week'
  ) AS wk
),
ev AS (
  SELECT date_trunc('week', at AT TIME ZONE 'Asia/Kolkata') AS wk, user_id, group_id FROM real_events
),
new_tasks AS (
  SELECT date_trunc('week', t.created_at AT TIME ZONE 'Asia/Kolkata') AS wk, t.source, t.status
  FROM tasks t JOIN real_users u ON u.id = t.created_by
  WHERE t.deleted_at IS NULL
),
signups AS (
  SELECT u.id, u.created_at, date_trunc('week', u.created_at AT TIME ZONE 'Asia/Kolkata') AS wk,
    EXISTS (
      SELECT 1 FROM real_events e
      WHERE e.user_id = u.id
        AND e.at >= u.created_at + interval '7 days'
        AND e.at <  u.created_at + interval '14 days'
    ) AS came_back
  FROM real_users u
)
SELECT
  to_char(w.wk, 'DD Mon') AS week,
  (SELECT count(DISTINCT user_id) FROM ev WHERE ev.wk = w.wk) AS people,
  (SELECT count(*) FROM (
     SELECT group_id FROM ev WHERE ev.wk = w.wk AND group_id IS NOT NULL
     GROUP BY group_id HAVING count(DISTINCT user_id) >= 2) g) AS groups,
  (SELECT count(*) FROM new_tasks n WHERE n.wk = w.wk) AS tasks,
  (SELECT count(*) FROM new_tasks n WHERE n.wk = w.wk AND n.source = 'voice') AS voice,
  (SELECT count(*) FROM new_tasks n WHERE n.wk = w.wk AND n.status = 'done') AS done,
  (SELECT count(*) FROM signups s WHERE s.wk = w.wk) AS new_users,
  (SELECT count(*) FROM signups s WHERE s.wk = w.wk AND s.created_at < now() - interval '14 days') AS cohort,
  (SELECT count(*) FROM signups s WHERE s.wk = w.wk AND s.created_at < now() - interval '14 days' AND s.came_back) AS retained
FROM weeks w
ORDER BY w.wk
`;

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '–');

const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const { rows } = await client.query(SQL);
    await client.query('ROLLBACK');
    // eslint-disable-next-line no-console -- a command-line report
    console.table(
      rows.map((r) => {
        const n = (k: string) => Number(r[k]);
        return {
          week: r.week,
          people: n('people'),
          groups: n('groups'),
          'tasks/pp': n('people') ? (n('tasks') / n('people')).toFixed(1) : '–',
          voice: pct(n('voice'), n('tasks')),
          done: pct(n('done'), n('tasks')),
          new: n('new_users'),
          'day-7': pct(n('retained'), n('cohort')),
        };
      }),
    );
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
