import { z } from 'zod';
import {
  CASE_LINK_TARGETS,
  CASE_SOURCES,
  CASE_STATUSES,
  CASE_TYPES,
  HOLD_TARGETS,
  LEGAL_STATUSES,
  REPORT_PRIORITIES,
  REPORT_REASONS,
  REPORT_TARGETS,
  STAFF_ROLES,
} from '../enums';
import { cleanLine, cleanText } from '../text';
import { emailSchema, otpSchema, phoneSchema } from './common';

const text = (max: number, min = 1) =>
  z
    .string()
    .transform(cleanText)
    .pipe(
      z
        .string()
        .min(min, { error: min > 1 ? 'too_short' : 'required' })
        .max(max, { error: 'too_long' }),
    );
const line = (max: number) =>
  z
    .string()
    .transform(cleanLine)
    .pipe(z.string().min(1, { error: 'required' }).max(max, { error: 'too_long' }));
const optionalText = (max: number) =>
  z
    .string()
    .transform(cleanText)
    .pipe(z.string().max(max, { error: 'too_long' }))
    .transform((v) => (v === '' ? null : v))
    .nullable()
    .optional();
const cursor = z.string().max(200).optional();
const limit = (max = 100, def = 50) => z.coerce.number().int().min(1).max(max).default(def);
const flag = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1')
  .optional();
const isoDate = z.iso.datetime({ offset: true, error: 'invalid_date' });

/* ── Staff access ── */

/** A 6-digit authenticator code, or a backup code like "k7wq-3mzp". */
export const adminCodeSchema = z
  .object({
    code: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^(\d{6}|[a-z0-9]{4}-?[a-z0-9]{4})$/, { error: 'invalid_otp' }),
  })
  .strict();

export const staffGrantSchema = z
  .object({ email: emailSchema, role: z.enum(STAFF_ROLES) })
  .strict();

/* ── Users and reports ── */

export const adminUserSearchSchema = z.object({
  q: z.string().trim().min(3, { error: 'too_short' }).max(254, { error: 'too_long' }),
});

export const adminReportListQuerySchema = z.object({
  status: z.enum(['open', 'actioned', 'dismissed']).default('open'),
  priority: z.enum(REPORT_PRIORITIES).optional(),
  reason: z.enum(REPORT_REASONS).optional(),
  target: z.enum(REPORT_TARGETS).optional(),
  overdue: flag,
  cursor,
  limit: limit(),
});

export const restoreTargetSchema = z.enum(['task', 'comment', 'group']);

/* ── Cases ── */

const caseLinkInput = z
  .object({ targetType: z.enum(CASE_LINK_TARGETS), targetId: z.uuid() })
  .strict();
export const caseLinkSchema = caseLinkInput;

/** Staff enter a case by hand (e.g. from the grievance email). */
export const caseCreateSchema = z
  .object({
    type: z.enum(CASE_TYPES),
    source: z.enum(CASE_SOURCES).default('email'),
    summary: text(2000),
    /** An existing account, or contact details for someone without one. */
    requesterUserId: z.uuid().optional(),
    requesterEmail: emailSchema.optional(),
    requesterPhone: phoneSchema.optional(),
    requesterName: line(80).optional(),
    requesterLocale: z.enum(['en', 'hi']).default('en'),
    /** When the complaint arrived (defaults to now). Deadlines count from here. */
    receivedAt: isoDate.optional(),
    links: z.array(caseLinkInput).max(10).default([]),
  })
  .strict();

export const caseUpdateSchema = z
  .object({
    status: z.enum(CASE_STATUSES).optional(),
    assignedTo: z.uuid().nullable().optional(),
    priority: z.enum(REPORT_PRIORITIES).optional(),
    resolution: optionalText(2000),
  })
  .strict();

export const caseNoteSchema = z.object({ body: text(4000) }).strict();

export const caseReplySchema = z
  .object({
    body: text(4000),
    /** Optionally change the status in the same step (e.g. resolve with the final reply). */
    status: z.enum(CASE_STATUSES).optional(),
  })
  .strict();

export const caseListQuerySchema = z.object({
  /** open = every status that isn't resolved or rejected. */
  status: z.enum(['open', 'closed', ...CASE_STATUSES]).default('open'),
  type: z.enum(CASE_TYPES).optional(),
  assignee: z.union([z.literal('me'), z.literal('none'), z.uuid()]).optional(),
  overdue: flag,
  cursor,
  limit: limit(),
});

/* ── People raising a complaint or data request ── */

/** What a person can raise. Same types as staff use. */
export const grievanceTypeSchema = z.enum(CASE_TYPES);

export const grievanceCreateSchema = z
  .object({
    type: grievanceTypeSchema,
    details: text(2000, 10),
    /** Signed in: optionally point at the task, comment, group or person it is about. */
    link: z
      .object({
        targetType: z.enum(['task', 'comment', 'group', 'user']),
        targetId: z.uuid(),
      })
      .strict()
      .optional(),
    /** Signed out: the email they confirmed with a code. */
    email: emailSchema.optional(),
    code: otpSchema.optional(),
    name: line(80).optional(),
    locale: z.enum(['en', 'hi']).optional(),
  })
  .strict();

export const grievanceEmailCodeSchema = z
  .object({ email: emailSchema, locale: z.enum(['en', 'hi']).optional() })
  .strict();

export const grievanceMessageSchema = z.object({ body: text(2000) }).strict();

export const caseRefSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^G-\d{4}-\d{4,}$/, { error: 'not_found' });

/* ── Legal requests ── */

const scopeSchema = z
  .object({
    userIds: z.array(z.uuid()).max(20).default([]),
    deletedAccountIds: z.array(z.uuid()).max(20).default([]),
    groupIds: z.array(z.uuid()).max(20).default([]),
    from: isoDate.nullable().optional(),
    to: isoDate.nullable().optional(),
    /** Also include tasks and comments the people in scope wrote (including hidden ones). */
    includeContent: z.boolean().default(false),
  })
  .strict()
  .refine((s) => s.userIds.length + s.deletedAccountIds.length + s.groupIds.length > 0, {
    error: 'required',
    path: ['userIds'],
  });

export const legalRequestCreateSchema = z
  .object({
    agency: line(200),
    agencyReference: line(200),
    legalBasis: line(300),
    receivedAt: isoDate,
    dueAt: isoDate.nullable().optional(),
    scope: scopeSchema,
    notes: optionalText(4000),
  })
  .strict();

export const legalRequestUpdateSchema = z
  .object({
    status: z.enum(LEGAL_STATUSES).optional(),
    dueAt: isoDate.nullable().optional(),
    notes: optionalText(4000),
  })
  .strict();

export const legalHoldCreateSchema = z
  .object({
    legalRequestId: z.uuid(),
    targetType: z.enum(HOLD_TARGETS),
    targetId: z.uuid(),
  })
  .strict();

export const legalListQuerySchema = z.object({
  status: z.enum(['active', ...LEGAL_STATUSES]).default('active'),
  cursor,
  limit: limit(),
});

/* ── Audit log ── */

export const auditListQuerySchema = z.object({
  actor: z.uuid().optional(),
  action: z
    .string()
    .regex(/^[a-z_]{2,60}$/)
    .optional(),
  targetType: z
    .string()
    .regex(/^[a-z_]{2,40}$/)
    .optional(),
  targetId: z.string().max(64).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  cursor,
  limit: limit(200, 100),
});
