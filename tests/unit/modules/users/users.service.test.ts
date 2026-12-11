import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { findUserByGoogleSubjectMock, upsertGoogleUserMock } = vi.hoisted(() => ({
  findUserByGoogleSubjectMock: vi.fn(),
  upsertGoogleUserMock: vi.fn(),
}));

vi.mock("@/modules/users/users.repository", () => ({
  findUserByGoogleSubject: findUserByGoogleSubjectMock,
  upsertGoogleUser: upsertGoogleUserMock,
}));

import {
  getOrganizerProfileByGoogleSubject,
  isVerifiedGoogleEmail,
  syncGoogleUserProfile,
} from "@/modules/users/users.service";
import type { GoogleUserProfile, UserDocument } from "@/modules/users/users.types";

describe("users service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("delegates Google profile persistence to the repository", async () => {
    const profile: GoogleUserProfile = {
      googleSubject: "google-subject-123",
      email: "organizer@example.com",
      displayName: "Party Organizer",
      profileImage: "https://example.com/profile.png",
    };

    await syncGoogleUserProfile(profile);

    expect(upsertGoogleUserMock).toHaveBeenCalledOnce();
    expect(upsertGoogleUserMock).toHaveBeenCalledWith(profile);
  });

  it("maps the repository document to the organizer profile returned by the API", async () => {
    const user: UserDocument = {
      _id: new ObjectId("507f1f77bcf86cd799439011"),
      googleSubject: "google-subject-123",
      email: "organizer@example.com",
      displayName: "Party Organizer",
      profileImage: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-02T00:00:00.000Z"),
    };
    findUserByGoogleSubjectMock.mockResolvedValue(user);

    await expect(getOrganizerProfileByGoogleSubject(user.googleSubject)).resolves.toEqual({
      id: user._id.toString(),
      email: user.email,
      displayName: user.displayName,
      profileImage: user.profileImage,
    });
    expect(findUserByGoogleSubjectMock).toHaveBeenCalledWith(user.googleSubject);
  });

  it("returns null when the repository has no matching organizer", async () => {
    findUserByGoogleSubjectMock.mockResolvedValue(null);

    await expect(getOrganizerProfileByGoogleSubject("unknown-google-subject")).resolves.toBeNull();
  });

  it("propagates repository errors", async () => {
    const error = new Error("Database unavailable");
    upsertGoogleUserMock.mockRejectedValue(error);

    await expect(
      syncGoogleUserProfile({
        googleSubject: "google-subject-123",
        email: "organizer@example.com",
        displayName: "Party Organizer",
        profileImage: null,
      }),
    ).rejects.toBe(error);
  });

  it("accepts only Google's explicit verified-email claim", () => {
    expect(isVerifiedGoogleEmail(true)).toBe(true);
    expect(isVerifiedGoogleEmail(false)).toBe(false);
    expect(isVerifiedGoogleEmail(undefined)).toBe(false);
    expect(isVerifiedGoogleEmail("true")).toBe(false);
  });
});
