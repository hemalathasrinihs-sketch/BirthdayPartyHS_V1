import { findUserByGoogleSubject, upsertGoogleUser } from "@/modules/users/users.repository";
import type { GoogleUserProfile, OrganizerProfile } from "@/modules/users/users.types";

export async function syncGoogleUserProfile(profile: GoogleUserProfile): Promise<void> {
  await upsertGoogleUser(profile);
}

export function isVerifiedGoogleEmail(emailVerified: unknown): boolean {
  return emailVerified === true;
}

export async function getOrganizerProfileByGoogleSubject(
  googleSubject: string,
): Promise<OrganizerProfile | null> {
  const user = await findUserByGoogleSubject(googleSubject);
  if (!user) return null;

  return {
    id: user._id.toString(),
    email: user.email,
    displayName: user.displayName,
    profileImage: user.profileImage,
  };
}
