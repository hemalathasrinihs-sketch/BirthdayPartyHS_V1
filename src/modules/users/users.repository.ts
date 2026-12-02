import { getDatabase } from "@/server/db/mongodb";
import type { GoogleUserProfile, UserDocument } from "@/modules/users/users.types";

export async function upsertGoogleUser(profile: GoogleUserProfile): Promise<void> {
  const database = await getDatabase();
  const users = database.collection<UserDocument>("users");
  const now = new Date();

  await users.createIndex({ googleSubject: 1 }, { unique: true });
  await users.updateOne(
    { googleSubject: profile.googleSubject },
    {
      $set: {
        email: profile.email,
        displayName: profile.displayName,
        profileImage: profile.profileImage,
        updatedAt: now,
      },
      $setOnInsert: { googleSubject: profile.googleSubject, createdAt: now },
    },
    { upsert: true },
  );
}

export async function findUserByGoogleSubject(googleSubject: string): Promise<UserDocument | null> {
  const database = await getDatabase();
  return database.collection<UserDocument>("users").findOne({ googleSubject });
}
