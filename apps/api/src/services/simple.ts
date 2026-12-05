import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type {
  PersonRef,
  SimpleChatRef,
  SimpleConversationDto,
  SimpleGroupDto,
  SimpleHomeDto,
  SimpleItemDto,
  SimplePersonDto,
} from '@todo/shared';
import type { Db } from '../db/client';
import { comments, files, groups, notifications, tasks, users } from '../db/schema';
import { notFound } from '../lib/errors';
import type { DirectService } from './direct';
import type { FileService } from './files';
import { groupIdsOf, type Viewer } from './membership';

type TaskRow = typeof tasks.$inferSelect;
type CommentRow = typeof comments.$inferSelect;

const MESSAGE_TYPES = ['task_assigned', 'comment_added'] as const;

/**
 * Simple mode (P4): a voice-first view built on tasks and comments, so there is no chat system.
 * Like WhatsApp, people and groups are separate:
 *   - a message to a person is a task assigned to them in your private space with them
 *     (a direct space, see direct.ts), so only the two of you see it;
 *   - a message to a group is a task in that group, for everyone in it.
 * A "reply" is a comment on it; "Yes, done" sets the task to Done.
 */
export function createSimpleService(db: Db, fileService: FileService, direct: DirectService) {
  const visibleTask = and(
    isNull(tasks.deletedAt),
    isNull(tasks.removedAt),
    sql`NOT EXISTS (SELECT 1 FROM users su WHERE su.id = ${tasks.createdBy} AND su.suspended_at IS NOT NULL)`,
  );

  /** People by id, with photos (suspended users left out). */
  async function refsFor(ids: string[]): Promise<Map<string, PersonRef>> {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map();
    const rows = await db
      .select({ id: users.id, name: users.name, image: users.image, avatarKey: files.storageKey })
      .from(users)
      .leftJoin(files, and(eq(files.id, users.avatarFileId), isNull(files.deletedAt)))
      .where(and(inArray(users.id, unique), isNull(users.suspendedAt)));
    return new Map(
      await Promise.all(rows.map(async (r) => [r.id, await direct.personRef(r)] as const)),
    );
  }

  /** Unheard messages: who sent what, and where. */
  async function unheard(viewer: Viewer) {
    const rows = await db
      .select({
        taskId: notifications.taskId,
        actorId: notifications.actorId,
        groupId: tasks.groupId,
        at: notifications.createdAt,
        type: notifications.type,
      })
      .from(notifications)
      .innerJoin(tasks, eq(tasks.id, notifications.taskId))
      .where(
        and(
          eq(notifications.userId, viewer.id),
          isNull(notifications.readAt),
          inArray(notifications.type, [...MESSAGE_TYPES]),
        ),
      )
      .orderBy(desc(notifications.createdAt));
    const keys = new Set(rows.map((r) => `${r.taskId}:${r.actorId}`));
    const byGroup = new Map<string, number>();
    for (const r of rows) if (r.groupId) byGroup.set(r.groupId, (byGroup.get(r.groupId) ?? 0) + 1);
    return { rows, keys, byGroup };
  }

  function taskItem(
    viewer: Viewer,
    t: TaskRow,
    from: PersonRef | null,
    unread: Set<string>,
    chat: SimpleChatRef,
  ): Promise<SimpleItemDto> {
    const fromMe = t.createdBy === viewer.id;
    return fileService.audioDto(t.audioFileId).then((audio) => ({
      kind: 'task' as const,
      id: t.id,
      taskId: t.id,
      fromMe,
      from,
      title: t.title,
      text: t.description,
      audio,
      status: t.status,
      forMe: t.assigneeId === viewer.id && t.status !== 'done',
      unread: !fromMe && unread.has(`${t.id}:${t.createdBy}`),
      createdAt: t.createdAt.toISOString(),
      chat,
    }));
  }

  async function replyItem(
    viewer: Viewer,
    c: CommentRow,
    task: TaskRow,
    from: PersonRef | null,
    unread: Set<string>,
    chat: SimpleChatRef,
  ): Promise<SimpleItemDto> {
    const fromMe = c.authorId === viewer.id;
    return {
      kind: 'reply',
      id: c.id,
      taskId: c.taskId,
      fromMe,
      from,
      title: null,
      text: c.removedAt ? null : c.body,
      audio: c.removedAt ? null : await fileService.audioDto(c.audioFileId),
      status: task.status,
      forMe: false,
      unread: !fromMe && unread.has(`${c.taskId}:${c.authorId}`),
      createdAt: c.createdAt.toISOString(),
      chat,
    };
  }

  /** The last 30 messages in a space, with their replies, oldest first. */
  async function itemsIn(
    viewer: Viewer,
    groupId: string,
    unread: Set<string>,
    chat: SimpleChatRef,
  ): Promise<SimpleItemDto[]> {
    const ts = await db
      .select()
      .from(tasks)
      .where(and(visibleTask, eq(tasks.groupId, groupId)))
      .orderBy(desc(tasks.createdAt))
      .limit(30);
    const cs = ts.length
      ? await db
          .select()
          .from(comments)
          .where(
            and(
              inArray(
                comments.taskId,
                ts.map((t) => t.id),
              ),
              isNull(comments.deletedAt),
            ),
          )
      : [];
    const refs = await refsFor(
      [...ts.map((t) => t.createdBy), ...cs.map((c) => c.authorId)].filter(
        (x): x is string => !!x && x !== viewer.id,
      ),
    );
    const byId = new Map(ts.map((t) => [t.id, t]));
    const items = await Promise.all([
      ...ts.map((t) => taskItem(viewer, t, refs.get(t.createdBy ?? '') ?? null, unread, chat)),
      ...cs
        // A suspended person's replies are hidden, like everywhere else.
        .filter((c) => c.authorId === viewer.id || refs.has(c.authorId ?? ''))
        .map((c) =>
          replyItem(
            viewer,
            c,
            byId.get(c.taskId)!,
            refs.get(c.authorId ?? '') ?? null,
            unread,
            chat,
          ),
        ),
    ]);
    return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /** The viewer's real groups, with member counts. */
  async function realGroups(viewer: Viewer) {
    const ids = await direct.realGroupIds(viewer);
    if (!ids.length) return [];
    return db
      .select({
        id: groups.id,
        name: groups.name,
        icon: groups.icon,
        memberCount: sql<number>`(SELECT count(*) FROM group_members m WHERE m.group_id = ${groups.id})::int`,
      })
      .from(groups)
      .where(and(inArray(groups.id, ids), isNull(groups.deletedAt), isNull(groups.removedAt)))
      .orderBy(asc(groups.name));
  }

  /** Last activity per space, for putting the busiest chats first. */
  async function lastActivity(groupIds: string[]) {
    if (!groupIds.length) return new Map<string, number>();
    const rows = await db
      .select({ groupId: tasks.groupId, at: sql<string>`max(${tasks.updatedAt})` })
      .from(tasks)
      .where(and(visibleTask, inArray(tasks.groupId, groupIds)))
      .groupBy(tasks.groupId);
    return new Map(rows.map((r) => [r.groupId!, new Date(r.at).getTime()]));
  }

  return {
    async home(viewer: Viewer): Promise<SimpleHomeDto> {
      const [contacts, gs, heard] = await Promise.all([
        direct.contactRows(viewer),
        realGroups(viewer),
        unheard(viewer),
      ]);
      const spaces = await direct.spacesWith(
        viewer,
        contacts.map((c) => c.id),
      );
      const personOfSpace = new Map([...spaces].map(([person, space]) => [space, person]));
      const recent = await lastActivity([...spaces.values(), ...gs.map((g) => g.id)]);
      const chatOf = (groupId: string | null): SimpleChatRef | null => {
        if (!groupId) return null;
        const person = personOfSpace.get(groupId);
        if (person) return { kind: 'person', id: person };
        if (gs.some((g) => g.id === groupId)) return { kind: 'group', id: groupId };
        return null; // a space with someone you no longer share a group with
      };

      const people: SimplePersonDto[] = (
        await Promise.all(
          contacts.map(async (c) => {
            const space = spaces.get(c.id) ?? null;
            return {
              ...(await direct.personRef(c)),
              groupId: space,
              unread: space ? (heard.byGroup.get(space) ?? 0) : 0,
            };
          }),
        )
      ).sort((a, b) => (recent.get(b.groupId ?? '') ?? 0) - (recent.get(a.groupId ?? '') ?? 0));
      const groupList: SimpleGroupDto[] = gs
        .map((g) => ({
          id: g.id,
          name: g.name,
          icon: g.icon,
          kind: 'group' as const,
          memberCount: g.memberCount,
          unread: heard.byGroup.get(g.id) ?? 0,
        }))
        .sort((a, b) => (recent.get(b.id) ?? 0) - (recent.get(a.id) ?? 0));

      // Newest unheard: the latest unread message or reply in a chat shown here.
      let newest: SimpleItemDto | null = null;
      const n = heard.rows.find((r) => r.actorId && chatOf(r.groupId));
      if (n?.taskId && n.actorId) {
        const [[t], refs] = await Promise.all([
          db
            .select()
            .from(tasks)
            .where(and(eq(tasks.id, n.taskId), visibleTask))
            .limit(1),
          refsFor([n.actorId]),
        ]);
        const from = refs.get(n.actorId);
        const chat = chatOf(n.groupId)!;
        if (t && from && viewer.groupRoles[t.groupId ?? '']) {
          if (n.type === 'comment_added') {
            const [c] = await db
              .select()
              .from(comments)
              .where(
                and(
                  eq(comments.taskId, t.id),
                  eq(comments.authorId, n.actorId),
                  isNull(comments.deletedAt),
                ),
              )
              .orderBy(desc(comments.createdAt))
              .limit(1);
            if (c) newest = await replyItem(viewer, c, t, from, heard.keys, chat);
          } else newest = await taskItem(viewer, t, from, heard.keys, chat);
        }
      }

      // The oldest open task someone else gave me, from a person or a group.
      let taskForMe: SimpleItemDto | null = null;
      const mine = groupIdsOf(viewer);
      if (mine.length) {
        const open = await db
          .select()
          .from(tasks)
          .where(
            and(
              visibleTask,
              inArray(tasks.groupId, mine),
              eq(tasks.assigneeId, viewer.id),
              ne(tasks.createdBy, viewer.id),
              ne(tasks.status, 'done'),
            ),
          )
          .orderBy(asc(tasks.createdAt))
          .limit(10);
        const t = open.find((x) => chatOf(x.groupId));
        if (t) {
          const refs = await refsFor(t.createdBy ? [t.createdBy] : []);
          taskForMe = await taskItem(
            viewer,
            t,
            refs.get(t.createdBy ?? '') ?? null,
            heard.keys,
            chatOf(t.groupId)!,
          );
        }
      }
      return { newest, taskForMe, people, groups: groupList };
    },

    /** Your private chat with one person (empty until the first message). */
    async personChat(viewer: Viewer, otherId: string): Promise<SimpleConversationDto> {
      const [contact] = await direct.contactRows(viewer, [otherId]);
      if (!contact) throw notFound(); // not someone I share a group with
      const [spaces, heard] = await Promise.all([
        direct.spacesWith(viewer, [otherId]),
        unheard(viewer),
      ]);
      const space = spaces.get(otherId) ?? null;
      const chat: SimpleChatRef = { kind: 'person', id: otherId };
      const items = space ? await itemsIn(viewer, space, heard.keys, chat) : [];
      return {
        kind: 'person',
        person: {
          ...(await direct.personRef(contact)),
          groupId: space,
          unread: items.filter((i) => i.unread).length,
        },
        items,
      };
    },

    /** A group's chat: its messages (tasks) and replies, seen by every member. */
    async groupChat(viewer: Viewer, groupId: string): Promise<SimpleConversationDto> {
      const g = (await realGroups(viewer)).find((x) => x.id === groupId);
      if (!g) throw notFound();
      const heard = await unheard(viewer);
      const items = await itemsIn(viewer, groupId, heard.keys, { kind: 'group', id: groupId });
      return {
        kind: 'group',
        group: {
          id: g.id,
          name: g.name,
          icon: g.icon,
          kind: 'group',
          memberCount: g.memberCount,
          unread: items.filter((i) => i.unread).length,
        },
        items,
      };
    },

    /** Listening to a chat: mark what was said there as heard. */
    async markHeard(viewer: Viewer, chat: SimpleChatRef) {
      let groupId: string | undefined;
      if (chat.kind === 'person')
        groupId = (await direct.spacesWith(viewer, [chat.id])).get(chat.id);
      else if (viewer.groupRoles[chat.id]) groupId = chat.id;
      if (!groupId) return;
      await db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.userId, viewer.id),
            isNull(notifications.readAt),
            inArray(
              notifications.taskId,
              db.select({ id: tasks.id }).from(tasks).where(eq(tasks.groupId, groupId)),
            ),
          ),
        );
    },
  };
}
export type SimpleService = ReturnType<typeof createSimpleService>;
