import { isPlaceholderEmail, type StaffPermission } from '@todo/shared';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config';
import type { NotificationService } from './notifications';
import type { StaffService } from './staff';

/**
 * Tells staff about things with a clock on them: urgent reports, new cases, replies from
 * requesters, and the 9:00 daily digest. Email + push, in English (the admin panel's language).
 * Nothing sensitive goes in the message itself: just what kind of item and a link.
 */
export function createStaffAlerts(d: {
  staff: StaffService;
  notifications: NotificationService;
  config: Config;
  log: FastifyBaseLogger;
}) {
  async function send(
    permission: StaffPermission,
    msg: { subject: string; text: string; path: string; tag: string },
    only?: (userId: string) => boolean,
  ) {
    try {
      const people = (await d.staff.withPermission(permission)).filter((p) => !only || only(p.id));
      const url = `${d.config.APP_ORIGIN}${msg.path}`;
      for (const p of people) {
        d.notifications.pushTo(p.id, {
          title: msg.subject,
          body: msg.text,
          url: msg.path,
          tag: msg.tag,
        });
        if (p.emailVerified && !p.emailIsPlaceholder && !isPlaceholderEmail(p.email))
          d.notifications.emailTo({
            to: p.email,
            subject: `[ToDo admin] ${msg.subject}`,
            text: `${msg.text}\n\nOpen: ${url}\n\nYou get this because you are on the ToDo admin team.`,
            purpose: `staff-${msg.tag.split(':')[0]}`,
          });
      }
    } catch (err) {
      d.log.error({ err }, 'staff alert failed');
    }
  }

  return {
    urgentReport(reportId: string, reason: string) {
      return send('reports', {
        subject: 'Urgent report: remove within 24 hours',
        text: `A report for ${reason.replace('_', ' ')} came in. The rules give 24 hours to act.`,
        path: `/admin/reports?report=${reportId}`,
        tag: `report:${reportId}`,
      });
    },
    newCase(c: { id: string; ref: string; type: string; urgent: boolean }) {
      return send('cases', {
        subject: `${c.urgent ? 'Urgent ' : ''}case ${c.ref}: ${c.type.replace(/_/g, ' ')}`,
        text: c.urgent
          ? `A new urgent case (${c.ref}) needs action within 24 hours.`
          : `A new case (${c.ref}) was opened.`,
        path: `/admin/cases/${c.id}`,
        tag: `case:${c.id}`,
      });
    },
    requesterReplied(c: { id: string; ref: string; assignedTo: string | null }) {
      return send(
        'cases',
        {
          subject: `New message on case ${c.ref}`,
          text: `The person who raised ${c.ref} sent a message.`,
          path: `/admin/cases/${c.id}`,
          tag: `case:${c.id}`,
        },
        c.assignedTo ? (id) => id === c.assignedTo : undefined,
      );
    },
    /** The 9:00 summary for one staff member (only sent when something needs attention). */
    digestTo(userId: string, lines: string[]) {
      if (!lines.length) return Promise.resolve();
      return send(
        'groups', // every staff role has it; `only` narrows to this person
        { subject: 'Daily summary', text: lines.join('\n'), path: '/admin', tag: 'digest:daily' },
        (id) => id === userId,
      );
    },
  };
}
export type StaffAlerts = ReturnType<typeof createStaffAlerts>;
