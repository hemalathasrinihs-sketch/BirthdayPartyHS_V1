import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import { isVerifiedGoogleEmail, syncGoogleUserProfile } from "@/modules/users/users.service";

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [Google],
  session: { strategy: "jwt" },
  callbacks: {
    async signIn({ account, profile, user }) {
      if (account?.provider !== "google" || !account.providerAccountId || !user.email) {
        return false;
      }

      const googleProfile = profile as { email_verified?: boolean } | undefined;
      if (!isVerifiedGoogleEmail(googleProfile?.email_verified)) return false;

      await syncGoogleUserProfile({
        googleSubject: account.providerAccountId,
        email: user.email,
        displayName: user.name ?? "",
        profileImage: user.image ?? null,
      });
      return true;
    },
    async session({ session, token }) {
      if (session.user && token.sub) session.user.id = token.sub;
      return session;
    },
  },
});
