import { staffCan } from '@todo/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config';
import type { Db } from '../db/client';
import { createCrypto } from '../lib/crypto';
import type { RedisClient } from '../lib/redis';
import { createAudit } from '../services/audit';
import { caseCounters, purgeCases } from '../services/cases';
import { legalCounters, purgeLegalRequests } from '../services/legal';
import type { NotificationService } from '../services/notifications';
import { reportCounters } from '../services/reports';
import { createStaffAlerts } from '../services/staff-alerts';
import { createStaffService } from '../services/staff';

interface Deps {
  db: Db;
  redis: RedisClient;
  config: Config;
  log: FastifyBaseLogger;
  notifications: NotificationService;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** 9:00 IST: each staff member gets the items with a clock on them in their area. */
export async function runStaffDigest(d: Deps, now = new Date()) {
  const crypto = createCrypto({
    encryptionKey: d.config.DATA_ENCRYPTION_KEY,
    ipSalt: d.config.IP_HASH_SALT,
  });
  const staff = createStaffService({ ...d, crypto, audit: createAudit(d.db, crypto) });
  const alerts = createStaffAlerts({
    staff,
    notifications: d.notifications,
    config: d.config,
    log: d.log,
  });
  const team = await staff.list();
  const reports = await reportCounters(d.db, now);
  const legal = await legalCounters(d.db, now);
  let sent = 0;
  for (const member of team) {
    const lines: string[] = [];
    if (staffCan(member.role, 'reports')) {
      if (reports.urgent) lines.push(`Urgent reports open: ${reports.urgent} (24-hour limit).`);
      if (reports.overdue) lines.push(`Reports past their due date: ${reports.overdue}.`);
    }
    if (staffCan(member.role, 'cases')) {
      const c = await caseCounters(d.db, member.role, now);
      if (c.overdue) lines.push(`Overdue cases: ${c.overdue}.`);
      if (c.dueToday) lines.push(`Cases due today: ${c.dueToday}.`);
      if (c.unassigned) lines.push(`${plural(c.unassigned, 'open case')} with nobody assigned.`);
    }
    if (staffCan(member.role, 'legal')) {
      if (legal.overdue) lines.push(`Legal requests past their due date: ${legal.overdue}.`);
      if (legal.dueSoon) lines.push(`Legal requests due within 7 days: ${legal.dueSoon}.`);
    }
    if (lines.length) {
      await alerts.digestTo(member.userId, lines);
      sent++;
    }
  }
  return { sent };
}

/** Part of the daily maintenance: closed cases and legal requests past retention. */
export async function purgeStaffRecords(db: Db, now = new Date()) {
  return {
    purgedCases: await purgeCases(db, now),
    purgedLegalRequests: await purgeLegalRequests(db, now),
  };
}
