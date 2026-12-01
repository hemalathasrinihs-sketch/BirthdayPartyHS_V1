import { auth } from "@/auth";
import { findUserByGoogleSubject } from "@/modules/users/users.repository";

export const runtime = "nodejs";

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json(
      { error: { code: "UNAUTHORIZED", message: "Organizer session is required." } },
      { status: 401 },
    );
  }

  const user = await findUserByGoogleSubject(session.user.id);
  if (!user) {
    return Response.json(
      { error: { code: "USER_NOT_FOUND", message: "Organizer profile was not found." } },
      { status: 404 },
    );
  }

  return Response.json({
    data: {
      user: {
        id: user._id.toString(),
        email: user.email,
        displayName: user.displayName,
        profileImage: user.profileImage,
      },
    },
    meta: {},
  });
}
