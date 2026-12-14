import { signIn } from "@/auth";

export default function SignInPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-6 py-16">
      <h1 className="text-3xl font-bold tracking-tight">Organizer sign in</h1>
      <p className="mt-3 text-stone-600">Use your Google account to continue.</p>
      <form
        action={async () => {
          "use server";
          await signIn("google", { redirectTo: "/dashboard" });
        }}
      >
        <button
          className="mt-8 rounded-lg border border-stone-300 bg-white px-5 py-3 font-semibold hover:bg-stone-50"
          type="submit"
        >
          Continue with Google
        </button>
      </form>
    </main>
  );
}
