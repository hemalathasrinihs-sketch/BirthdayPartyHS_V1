import { auth } from "@/auth";
import { getOrganizerProfileByGoogleSubject } from "@/modules/users/users.service";

export const runtime = "nodejs";

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json(
      { error: { code: "UNAUTHORIZED", message: "Organizer session is required." } },
      { status: 401 },
    );
  }

  const user = await getOrganizerProfileByGoogleSubject(session.user.id);
  if (!user) {
    return Response.json(
      { error: { code: "USER_NOT_FOUND", message: "Organizer profile was not found." } },
      { status: 404 },
    );
  }

  return Response.json({
    data: {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        profileImage: user.profileImage,
      },
    },
    meta: {},
  });
}
