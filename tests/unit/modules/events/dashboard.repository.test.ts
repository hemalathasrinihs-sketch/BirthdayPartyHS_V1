import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { findEventsByIds } from "@/modules/events/events.repository";
import {
  findActiveEventMembersByEvents,
  findActiveEventMembersByUser,
} from "@/modules/memberships/memberships.repository";

function databaseWithFind() {
  const toArray = vi.fn().mockResolvedValue([]);
  const find = vi.fn(() => ({ toArray }));
  const collection = vi.fn(() => ({ find }));
  return { database: { collection } as unknown as Db, collection, find, toArray };
}

describe("dashboard read repositories", () => {
  it("queries only active memberships for the resolved internal user ID", async () => {
    const { database, collection, find } = databaseWithFind();
    const userId = new ObjectId();

    await findActiveEventMembersByUser(database, userId);

    expect(collection).toHaveBeenCalledWith("eventMembers");
    expect(find).toHaveBeenCalledWith({ userId, status: "ACTIVE" });
  });

  it("loads matching events and active organizers in batches", async () => {
    const { database: eventsDatabase, find: findEvents } = databaseWithFind();
    const { database: membershipsDatabase, find: findMembers } = databaseWithFind();
    const eventIds = [new ObjectId(), new ObjectId()];

    await findEventsByIds(eventsDatabase, eventIds);
    await findActiveEventMembersByEvents(membershipsDatabase, eventIds);

    expect(findEvents).toHaveBeenCalledWith({ _id: { $in: eventIds } });
    expect(findMembers).toHaveBeenCalledWith({ eventId: { $in: eventIds }, status: "ACTIVE" });
  });

  it("avoids database reads when the organizer has no event memberships", async () => {
    const events = databaseWithFind();
    const members = databaseWithFind();

    await findEventsByIds(events.database, []);
    await findActiveEventMembersByEvents(members.database, []);

    expect(events.collection).not.toHaveBeenCalled();
    expect(members.collection).not.toHaveBeenCalled();
  });
});
