import { ObjectId } from "mongodb";
import { normalizeMembershipEmail } from "@/modules/memberships/memberships.schemas";
import {
  deleteActiveEventMembershipByUserAndEvent,
  findActiveEventMembershipsByUser,
  findEventMemberById,
  findEventMembersByEventAndEmail,
  insertActiveEventMembership,
  insertEventMember,
  updateEventMember,
} from "@/modules/memberships/memberships.repository";
import { getOrganizerProfileByGoogleSubject } from "@/modules/users/users.service";
import { getDatabase, withMongoTransaction } from "@/server/db/mongodb";

export class MembershipServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function asInternalUserId(id: string): ObjectId {
  if (!ObjectId.isValid(id)) {
    throw new MembershipServiceError(
      "USER_INVARIANT",
      "The organizer record has an invalid internal ID.",
    );
  }
  return new ObjectId(id);
}

async function assertActiveEvent(
  database: Parameters<Parameters<typeof withMongoTransaction>[0]>[0],
  eventId: ObjectId,
  now: Date,
  session: Parameters<Parameters<typeof withMongoTransaction>[0]>[1],
): Promise<void> {
  if (!Number.isFinite(now.getTime())) {
    throw new MembershipServiceError("EVENT_NOT_ACTIVE", "The event is not active.");
  }
  const event = await database.collection("events").findOne({ _id: eventId }, { session });
  if (
    !event ||
    event.status !== "ACTIVE" ||
    !(event.archiveAt instanceof Date) ||
    !Number.isFinite(event.archiveAt.getTime()) ||
    event.archiveAt.getTime() <= now.getTime()
  ) {
    throw new MembershipServiceError("EVENT_NOT_ACTIVE", "The event is not active.");
  }
}

export async function inviteCoOrganizer(
  input: { eventId: string; googleSubject: string; email: string },
  now = new Date(),
) {
  const eventId = new ObjectId(input.eventId);
  const owner = await getOrganizerProfileByGoogleSubject(input.googleSubject);
  if (!owner)
    throw new MembershipServiceError("USER_NOT_FOUND", "Authenticated organizer was not found.");
  const ownerId = asInternalUserId(owner.id);
  const email = normalizeMembershipEmail(input.email);

  return withMongoTransaction(async (database, session) => {
    await assertActiveEvent(database, eventId, now, session);
    const event = await database
      .collection("events")
      .findOne({ _id: eventId, ownerId }, { session });
    if (!event)
      throw new MembershipServiceError(
        "FORBIDDEN",
        "Only the event owner can invite co-organizers.",
      );

    const matches = await findEventMembersByEventAndEmail(database, eventId, email, session);
    if (matches.length > 1)
      throw new MembershipServiceError(
        "MEMBERSHIP_INVARIANT",
        "Multiple memberships use this event email.",
      );
    const existing = matches[0];
    if (existing?.role === "OWNER")
      throw new MembershipServiceError(
        "MEMBERSHIP_CONFLICT",
        "The event owner cannot be invited as a co-organizer.",
      );
    if (existing?.status === "ACTIVE" || existing?.status === "PENDING") return existing;

    const invitedAt = now;
    if (existing) {
      if (
        !(await updateEventMember(
          database,
          existing._id,
          {
            userId: null,
            status: "PENDING",
            invitedAt,
            joinedAt: null,
            removedAt: null,
          },
          session,
          now,
        ))
      ) {
        throw new MembershipServiceError("MEMBERSHIP_CONFLICT", "Membership changed concurrently.");
      }
      return {
        ...existing,
        userId: null,
        status: "PENDING" as const,
        invitedAt,
        joinedAt: null,
        removedAt: null,
        updatedAt: now,
      };
    }

    return insertEventMember(
      database,
      {
        eventId,
        userId: null,
        email,
        role: "CO_ORGANIZER",
        status: "PENDING",
        invitedAt,
        createdAt: now,
        updatedAt: now,
      },
      session,
    );
  });
}

async function findCommittedAcceptance(
  eventId: ObjectId,
  email: string,
  userId: ObjectId,
  now: Date,
) {
  const database = await getDatabase();
  const event = await database.collection("events").findOne({ _id: eventId });
  if (
    !Number.isFinite(now.getTime()) ||
    !event ||
    event.status !== "ACTIVE" ||
    !(event.archiveAt instanceof Date) ||
    !Number.isFinite(event.archiveAt.getTime()) ||
    event.archiveAt.getTime() <= now.getTime()
  ) {
    return null;
  }
  const matches = await findEventMembersByEventAndEmail(database, eventId, email);
  if (matches.length > 1)
    throw new MembershipServiceError(
      "MEMBERSHIP_INVARIANT",
      "Multiple memberships use this event email.",
    );
  const member = matches[0];
  if (!member) return null;
  if (member.userId && !member.userId.equals(userId)) {
    throw new MembershipServiceError(
      "INVITATION_ALREADY_ACCEPTED",
      "The invitation is linked to another organizer.",
    );
  }
  const locks = await findActiveEventMembershipsByUser(database, userId);
  if (locks.length > 1)
    throw new MembershipServiceError(
      "MEMBERSHIP_INVARIANT",
      "Multiple active-event locks exist for this organizer.",
    );

  if (member.status === "ACTIVE") {
    if (member.role !== "CO_ORGANIZER") {
      throw new MembershipServiceError(
        "MEMBERSHIP_INVARIANT",
        "The accepted membership is not a co-organizer membership.",
      );
    }
    if (!member.userId) {
      throw new MembershipServiceError(
        "MEMBERSHIP_INVARIANT",
        "An active membership has no linked organizer ID.",
      );
    }
    if (!member.userId.equals(userId)) {
      throw new MembershipServiceError(
        "INVITATION_ALREADY_ACCEPTED",
        "The invitation was accepted by another organizer.",
      );
    }
    if (
      locks.length !== 1 ||
      !locks[0].eventId.equals(eventId) ||
      locks[0].role !== "CO_ORGANIZER"
    ) {
      throw new MembershipServiceError(
        "MEMBERSHIP_INVARIANT",
        "The accepted membership and active-event lock do not match.",
      );
    }
    return { ...member, userId, status: "ACTIVE" as const };
  }

  if (locks.length === 1) {
    if (!locks[0].eventId.equals(eventId)) {
      throw new MembershipServiceError(
        "ACTIVE_EVENT_CONFLICT",
        "This organizer already belongs to another active event.",
      );
    }
    throw new MembershipServiceError(
      "MEMBERSHIP_INVARIANT",
      "An active-event lock exists without an active membership.",
    );
  }
  return null;
}

export async function acceptCoOrganizerInvitation(
  input: { eventId: string; googleSubject: string },
  now = new Date(),
) {
  const eventId = new ObjectId(input.eventId);
  const profile = await getOrganizerProfileByGoogleSubject(input.googleSubject);
  if (!profile)
    throw new MembershipServiceError("USER_NOT_FOUND", "Authenticated organizer was not found.");
  // Auth.js persists Users only after Google reports email_verified === true.
  const userId = asInternalUserId(profile.id);
  const email = normalizeMembershipEmail(profile.email);

  try {
    return await withMongoTransaction(async (database, session) => {
      await assertActiveEvent(database, eventId, now, session);
      const matches = await findEventMembersByEventAndEmail(database, eventId, email, session);
      if (matches.length !== 1 || matches[0].role !== "CO_ORGANIZER") {
        throw new MembershipServiceError(
          "INVITATION_NOT_FOUND",
          "No pending invitation matches this account.",
        );
      }
      const member = matches[0];
      if (member.status === "ACTIVE") {
        if (!member.userId) {
          throw new MembershipServiceError(
            "MEMBERSHIP_INVARIANT",
            "An active membership has no linked organizer ID.",
          );
        }
        if (!member.userId.equals(userId)) {
          throw new MembershipServiceError(
            "INVITATION_ALREADY_ACCEPTED",
            "The invitation was accepted by another organizer.",
          );
        }
        const currentLocks = await findActiveEventMembershipsByUser(database, userId, session);
        if (
          currentLocks.length !== 1 ||
          !currentLocks[0].eventId.equals(eventId) ||
          currentLocks[0].role !== "CO_ORGANIZER"
        ) {
          throw new MembershipServiceError(
            "MEMBERSHIP_INVARIANT",
            "The accepted membership and active-event lock do not match.",
          );
        }
        return member;
      }
      if (member.status !== "PENDING")
        throw new MembershipServiceError(
          "INVITATION_NOT_FOUND",
          "No pending invitation matches this account.",
        );
      if (member.userId && !member.userId.equals(userId)) {
        throw new MembershipServiceError(
          "INVITATION_ALREADY_ACCEPTED",
          "The invitation is linked to another organizer.",
        );
      }

      const locks = await findActiveEventMembershipsByUser(database, userId, session);
      if (locks.length > 1)
        throw new MembershipServiceError(
          "MEMBERSHIP_INVARIANT",
          "Multiple active-event locks exist for this organizer.",
        );
      if (locks.length === 1) {
        if (!locks[0].eventId.equals(eventId))
          throw new MembershipServiceError(
            "ACTIVE_EVENT_CONFLICT",
            "This organizer already belongs to another active event.",
          );
        throw new MembershipServiceError(
          "MEMBERSHIP_INVARIANT",
          "An active-event lock exists without an active membership.",
        );
      }

      if (
        !(await updateEventMember(
          database,
          member._id,
          { userId, status: "ACTIVE", joinedAt: now, removedAt: null },
          session,
          now,
        ))
      ) {
        throw new MembershipServiceError("MEMBERSHIP_CONFLICT", "Membership changed concurrently.");
      }
      await insertActiveEventMembership(
        database,
        { userId, eventId, role: "CO_ORGANIZER", createdAt: now },
        session,
      );
      return {
        ...member,
        userId,
        status: "ACTIVE" as const,
        joinedAt: now,
        removedAt: null,
        updatedAt: now,
      };
    });
  } catch (error) {
    const committed = await findCommittedAcceptance(eventId, email, userId, now);
    if (committed) return committed;
    throw error;
  }
}

export async function removeCoOrganizer(
  input: { eventId: string; googleSubject: string; membershipId: string },
  now = new Date(),
): Promise<void> {
  const eventId = new ObjectId(input.eventId);
  const owner = await getOrganizerProfileByGoogleSubject(input.googleSubject);
  if (!owner)
    throw new MembershipServiceError("USER_NOT_FOUND", "Authenticated organizer was not found.");
  const ownerId = asInternalUserId(owner.id);
  const membershipId = new ObjectId(input.membershipId);

  await withMongoTransaction(async (database, session) => {
    await assertActiveEvent(database, eventId, now, session);
    const event = await database
      .collection("events")
      .findOne({ _id: eventId, ownerId }, { session });
    if (!event)
      throw new MembershipServiceError(
        "FORBIDDEN",
        "Only the event owner can remove co-organizers.",
      );
    const member = await findEventMemberById(database, membershipId, session);
    if (
      !member ||
      !member.eventId.equals(eventId) ||
      member.role !== "CO_ORGANIZER" ||
      member.status !== "ACTIVE" ||
      !member.userId
    ) {
      throw new MembershipServiceError(
        "MEMBERSHIP_NOT_FOUND",
        "Active co-organizer membership was not found.",
      );
    }

    const locks = await findActiveEventMembershipsByUser(database, member.userId, session);
    if (
      locks.length !== 1 ||
      !locks[0].userId.equals(member.userId) ||
      !locks[0].eventId.equals(eventId) ||
      locks[0].role !== "CO_ORGANIZER"
    ) {
      throw new MembershipServiceError(
        "MEMBERSHIP_INVARIANT",
        "Expected exactly one matching co-organizer lock.",
      );
    }
    if (
      !(await deleteActiveEventMembershipByUserAndEvent(
        database,
        member.userId,
        eventId,
        "CO_ORGANIZER",
        session,
      ))
    ) {
      throw new MembershipServiceError(
        "MEMBERSHIP_INVARIANT",
        "The co-organizer lock changed before release.",
      );
    }
    if (
      !(await updateEventMember(
        database,
        membershipId,
        { status: "REMOVED", removedAt: now },
        session,
        now,
      ))
    ) {
      throw new MembershipServiceError("MEMBERSHIP_CONFLICT", "Membership changed concurrently.");
    }
  });
}
