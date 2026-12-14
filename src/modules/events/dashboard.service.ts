import { ObjectId } from "mongodb";
import { findEventsByIds } from "@/modules/events/events.repository";
import type { EventDocument, EventStatus } from "@/modules/events/events.types";
import {
  findActiveEventMembersByEvents,
  findActiveEventMembersByUser,
  type EventMemberDocument,
} from "@/modules/memberships/memberships.repository";
import { getOrganizerProfileByGoogleSubject } from "@/modules/users/users.service";
import { getDatabase } from "@/server/db/mongodb";

const RECOVERY_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

export class DashboardServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type DashboardOrganizer = { role: "OWNER" | "CO_ORGANIZER"; email: string };

export type DashboardEvent = {
  id: string;
  childName: string;
  eventDate: string;
  timezone: string;
  theme: string;
  venue?: EventDocument["venue"];
  status: Exclude<EventStatus, "DELETED">;
  role: "OWNER" | "CO_ORGANIZER";
  organizers: DashboardOrganizer[];
};

export type DeletedDashboardEvent = Omit<DashboardEvent, "status"> & {
  status: "DELETED";
  deletedAt: Date | null;
  purgeAt: Date | null;
  canRestore: boolean;
};

export type OrganizerDashboard = {
  organizerName: string;
  organizerEmail: string;
  canSeeDeletedEvents: boolean;
  activeEvents: DashboardEvent[];
  archivedEvents: DashboardEvent[];
  deletedEvents: DeletedDashboardEvent[];
};

function isValidDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function effectiveStatus(event: EventDocument, now: Date): EventStatus {
  if (
    event.status === "ACTIVE" &&
    isValidDate(event.archiveAt) &&
    event.archiveAt.getTime() <= now.getTime()
  ) {
    return "ARCHIVED";
  }
  return event.status;
}

function organizerList(members: EventMemberDocument[]): DashboardOrganizer[] {
  return members
    .filter((member) => member.role === "OWNER" || member.role === "CO_ORGANIZER")
    .map((member) => ({ role: member.role, email: member.email }))
    .sort((left, right) => (left.role === "OWNER" ? -1 : right.role === "OWNER" ? 1 : 0));
}

export async function getOrganizerDashboard(
  googleSubject: string,
  now = new Date(),
): Promise<OrganizerDashboard> {
  if (!googleSubject)
    throw new DashboardServiceError("UNAUTHORIZED", "Organizer session is required.");
  if (!isValidDate(now)) throw new DashboardServiceError("INVALID_TIME", "Invalid dashboard time.");

  const profile = await getOrganizerProfileByGoogleSubject(googleSubject);
  if (!profile || !ObjectId.isValid(profile.id)) {
    throw new DashboardServiceError("USER_NOT_FOUND", "Organizer profile was not found.");
  }
  const userId = new ObjectId(profile.id);
  const database = await getDatabase();
  const memberships = await findActiveEventMembersByUser(database, userId);
  const eventIds = memberships.map((membership) => membership.eventId);
  const [events, allOrganizers] = await Promise.all([
    findEventsByIds(database, eventIds),
    findActiveEventMembersByEvents(database, eventIds),
  ]);

  const membershipByEvent = new Map(
    memberships.map((membership) => [membership.eventId.toHexString(), membership]),
  );
  const organizersByEvent = new Map<string, EventMemberDocument[]>();
  for (const organizer of allOrganizers) {
    const key = organizer.eventId.toHexString();
    const values = organizersByEvent.get(key) ?? [];
    values.push(organizer);
    organizersByEvent.set(key, values);
  }

  const visibleEvents: Array<DashboardEvent | DeletedDashboardEvent> = [];
  for (const event of events) {
    const eventKey = event._id.toHexString();
    const membership = membershipByEvent.get(eventKey);
    if (!membership || (event.status === "DELETED" && membership.role !== "OWNER")) continue;
    if (membership.role === "OWNER" && !event.ownerId.equals(userId)) continue;
    const common = {
      id: eventKey,
      childName: event.childName,
      eventDate: event.eventDate,
      timezone: event.timezone,
      theme: event.theme,
      ...(event.venue ? { venue: event.venue } : {}),
      role: membership.role,
      organizers: organizerList(organizersByEvent.get(eventKey) ?? []),
    };
    if (event.status === "DELETED") {
      const deletedAt = isValidDate(event.deletedAt) ? event.deletedAt : null;
      const purgeAt = isValidDate(event.purgeAt) ? event.purgeAt : null;
      const canRestore =
        deletedAt !== null &&
        purgeAt !== null &&
        deletedAt.getTime() <= now.getTime() &&
        now.getTime() < purgeAt.getTime() &&
        now.getTime() - deletedAt.getTime() < RECOVERY_PERIOD_MS;
      visibleEvents.push({
        ...common,
        status: "DELETED",
        deletedAt,
        purgeAt,
        canRestore,
      });
      continue;
    }
    const status = effectiveStatus(event, now);
    if (status === "DELETED") continue;
    visibleEvents.push({ ...common, status });
  }

  visibleEvents.sort((left, right) => left.eventDate.localeCompare(right.eventDate));
  return {
    organizerName: profile.displayName,
    organizerEmail: profile.email,
    canSeeDeletedEvents: memberships.some((membership) => membership.role === "OWNER"),
    activeEvents: visibleEvents.filter(
      (event): event is DashboardEvent => event.status === "ACTIVE",
    ),
    archivedEvents: visibleEvents.filter(
      (event): event is DashboardEvent => event.status === "ARCHIVED",
    ),
    deletedEvents: visibleEvents.filter(
      (event): event is DeletedDashboardEvent => event.status === "DELETED",
    ),
  };
}
