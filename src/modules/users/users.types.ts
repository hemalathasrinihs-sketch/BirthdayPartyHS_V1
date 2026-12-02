import type { ObjectId } from "mongodb";

export type GoogleUserProfile = {
  googleSubject: string;
  email: string;
  displayName: string;
  profileImage: string | null;
};

export type UserDocument = GoogleUserProfile & {
  _id: ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export type OrganizerProfile = {
  id: string;
  email: string;
  displayName: string;
  profileImage: string | null;
};
