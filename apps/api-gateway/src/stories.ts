import type { PrismaClient } from "@katsapp/db-postgres";

export interface IceServerEntry {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/**
 * Pure helper computing non-blocked story author IDs visible to `ownUserId`.
 */
export function filterVisibleStoryAuthors(
  ownUserId: string,
  candidatePeerIds: Iterable<string>,
  blockedUserIds: Set<string>
): string[] {
  const visible = new Set<string>([ownUserId]);
  for (const peerId of candidatePeerIds) {
    if (peerId !== ownUserId && !blockedUserIds.has(peerId)) {
      visible.add(peerId);
    }
  }
  return Array.from(visible);
}

export async function resolveStoryVisibleUserIds(
  prisma: PrismaClient,
  userId: string
): Promise<string[]> {
  const [contacts, participations, blocks] = await Promise.all([
    prisma.userContact.findMany({
      where: { ownerId: userId, isBlocked: false },
      select: { contactUserId: true }
    }),
    prisma.conversationParticipant.findMany({
      where: {
        conversation: {
          participants: { some: { userId } }
        }
      },
      select: { userId: true }
    }),
    prisma.userContact.findMany({
      where: {
        isBlocked: true,
        OR: [{ ownerId: userId }, { contactUserId: userId }]
      },
      select: { ownerId: true, contactUserId: true }
    })
  ]);

  const blockedSet = new Set<string>();
  for (const b of blocks) {
    blockedSet.add(b.ownerId === userId ? b.contactUserId : b.ownerId);
  }

  const candidates = [
    ...contacts.map((c) => c.contactUserId),
    ...participations.map((p) => p.userId)
  ];

  return filterVisibleStoryAuthors(userId, candidates, blockedSet);
}

export function buildIceServersConfig(env: NodeJS.ProcessEnv = process.env): IceServerEntry[] {
  const servers: IceServerEntry[] = [
    { urls: env.STUN_URL ?? "stun:stun.l.google.com:19302" }
  ];

  if (env.TURN_URL) {
    servers.push({
      urls: env.TURN_URL,
      ...(env.TURN_USERNAME ? { username: env.TURN_USERNAME } : {}),
      ...(env.TURN_CREDENTIAL ? { credential: env.TURN_CREDENTIAL } : {})
    });
  }

  return servers;
}
