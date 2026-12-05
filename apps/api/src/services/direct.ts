import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { ContactDto, PersonRef } from '@todo/shared';
import type { Db } from '../db/client';
import { files, groupMembers, groups, users } from '../db/schema';
import { notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import type { AvatarUrl } from './avatars';
import { groupIdsOf, type Viewer } from './membership';

/**
 * Direct spaces: a private "group" of exactly two people, so a message to a person is seen by
 * them only (like a WhatsApp chat). Built on groups so every existing members-only check
 * protects it; kind = 'direct' keeps it out of group lists and group management.
 *
 * Rule: you can only message someone you currently share a real group with. If that stops
 * (someone leaves or is removed), the space stays readable but nothing new can be sent.
 */
export const directKey = (a: string, b: string) => [a, b].sort().join(':');

export function createDirectService(db: Db, avatarUrl: AvatarUrl) {
  /** The viewer's real (non-direct) groups. */
  async function realGroupIds(viewer: Viewer): Promise<string[]> {
    const ids = groupIdsOf(viewer);
    if (!ids.length) return [];
    const rows = await db
      .select({ id: groups.id })
      .from(groups)
      .where(and(inArray(groups.id, ids), eq(groups.kind, 'group')));
    return rows.map((r) => r.id);
  }

  /** People who share a real group with the viewer (suspended users left out), earliest first. */
  async function contactRows(viewer: Viewer, ids?: string[]) {
    const groupIds = await realGroupIds(viewer);
    if (!groupIds.length || ids?.length === 0) return [];
    const rows = await db
      .select({
        id: users.id,
        name: users.name,
        image: users.image,
        avatarKey: files.storageKey,
      })
      .from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .leftJoin(files, and(eq(files.id, users.avatarFileId), isNull(files.deletedAt)))
      .where(
        and(
          inArray(groupMembers.groupId, groupIds),
          ne(groupMembers.userId, viewer.id),
          isNull(users.suspendedAt),
          ids ? inArray(users.id, ids) : undefined,
        ),
      )
      .orderBy(asc(groupMembers.joinedAt));
    const seen = new Map<string, (typeof rows)[number]>();
    for (const r of rows) if (!seen.has(r.id)) seen.set(r.id, r);
    return [...seen.values()];
  }

  async function personRef(r: {
    id: string;
    name: string;
    image: string | null;
    avatarKey: string | null;
  }): Promise<PersonRef> {
    return {
      id: r.id,
      name: r.name,
      avatarUrl: await avatarUrl({ avatarKey: r.avatarKey, image: r.image }),
    };
  }

  /** otherId → the viewer's direct space with them, for spaces the viewer is still in. */
  async function spacesWith(viewer: Viewer, otherIds: string[]): Promise<Map<string, string>> {
    if (!otherIds.length) return new Map();
    const keys = otherIds.map((o) => directKey(viewer.id, o));
    const rows = await db
      .select({ id: groups.id, key: groups.directKey })
      .from(groups)
      .where(
        and(
          eq(groups.kind, 'direct'),
          inArray(groups.directKey, keys),
          isNull(groups.deletedAt),
          isNull(groups.removedAt),
        ),
      );
    const out = new Map<string, string>();
    for (const r of rows) {
      if (!viewer.groupRoles[r.id] || !r.key) continue;
      const other = r.key.split(':').find((x) => x !== viewer.id);
      if (other) out.set(other, r.id);
    }
    return out;
  }

  /** The other member of a direct space (null if they deleted their account). */
  async function otherMember(groupId: string, viewerId: string) {
    const [r] = await db
      .select({
        id: users.id,
        name: users.name,
        image: users.image,
        avatarKey: files.storageKey,
        suspendedAt: users.suspendedAt,
      })
      .from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .leftJoin(files, and(eq(files.id, users.avatarFileId), isNull(files.deletedAt)))
      .where(and(eq(groupMembers.groupId, groupId), ne(groupMembers.userId, viewerId)))
      .limit(1);
    return r ?? null;
  }

  return {
    contactRows,
    personRef,
    spacesWith,
    realGroupIds,

    async otherPerson(groupId: string, viewerId: string): Promise<PersonRef | null> {
      const r = await otherMember(groupId, viewerId);
      return r ? personRef(r) : null;
    },

    /** People in the full app: everyone you share a group with, plus your space with them. */
    async contacts(viewer: Viewer): Promise<ContactDto[]> {
      const rows = await contactRows(viewer);
      const spaces = await spacesWith(
        viewer,
        rows.map((r) => r.id),
      );
      const out = await Promise.all(
        rows.map(async (r) => ({
          ...(await personRef(r)),
          directGroupId: spaces.get(r.id) ?? null,
        })),
      );
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },

    /** The private space with someone you share a group with, created on first use. */
    async ensure(viewer: Viewer, otherId: string): Promise<string> {
      if (otherId === viewer.id) throw notFound();
      const [contact] = await contactRows(viewer, [otherId]);
      if (!contact) throw notFound(); // never reveal whether someone exists
      const key = directKey(viewer.id, otherId);
      const existing = await db.query.groups.findFirst({ where: eq(groups.directKey, key) });
      if (existing) {
        if (existing.deletedAt || existing.removedAt) throw notFound();
        // One of them was a member before deleting an account and coming back: put them back.
        await db
          .insert(groupMembers)
          .values([viewer.id, otherId].map((userId) => ({ groupId: existing.id, userId })))
          .onConflictDoNothing();
        return existing.id;
      }
      const id = newId();
      return db.transaction(async (tx) => {
        const [made] = await tx
          .insert(groups)
          .values({ id, name: '', kind: 'direct', directKey: key, createdBy: viewer.id })
          .onConflictDoNothing({ target: groups.directKey })
          .returning({ id: groups.id });
        if (!made) {
          // Both opened the chat at the same moment: use theirs.
          const other = await tx.query.groups.findFirst({ where: eq(groups.directKey, key) });
          if (!other) throw notFound();
          return other.id;
        }
        await tx.insert(groupMembers).values([
          { groupId: id, userId: viewer.id, role: 'member' },
          { groupId: id, userId: otherId, role: 'member' },
        ]);
        return id;
      });
    },

    /**
     * Before anything new is added to a group: in a direct space, the two must still share a
     * real group. Anything else passes (the usual membership checks still apply).
     */
    async assertCanPost(viewer: Viewer, groupId: string | null) {
      if (!groupId) return;
      const g = await db.query.groups.findFirst({
        where: eq(groups.id, groupId),
        columns: { kind: true },
      });
      if (g?.kind !== 'direct') return;
      const other = await otherMember(groupId, viewer.id);
      if (!other || other.suspendedAt) throw notFound();
      const [shared] = await contactRows(viewer, [other.id]);
      if (!shared) throw notFound();
    },

    /** Kinds of the given groups, for callers that must treat direct spaces differently. */
    async kinds(ids: string[]) {
      if (!ids.length) return new Map<string, 'group' | 'direct'>();
      const rows = await db
        .select({ id: groups.id, kind: groups.kind })
        .from(groups)
        .where(inArray(groups.id, ids));
      return new Map(rows.map((r) => [r.id, r.kind]));
    },
  };
}
export type DirectService = ReturnType<typeof createDirectService>;

/** SQL: names of a direct space's members as "id:name", for showing the other person's name. */
export const directMemberNames = sql<string[] | null>`(
  CASE WHEN ${groups.kind} = 'direct' THEN (
    SELECT array_agg(du.id || ':' || du.name) FROM group_members dgm
    JOIN users du ON du.id = dgm.user_id WHERE dgm.group_id = ${groups.id}
  ) END)`;

/** From directMemberNames: the name that isn't the viewer's. */
export function otherName(names: string[] | null, viewerId: string): string {
  for (const n of names ?? []) {
    const i = n.indexOf(':');
    if (n.slice(0, i) !== viewerId) return n.slice(i + 1);
  }
  return '';
}
