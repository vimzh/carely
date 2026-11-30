import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";

export const googleSignInEnabled = Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET);
export const guestSignInEnabled = process.env.CARELY_GUEST_ACCESS === undefined
  ? process.env.NODE_ENV === "development"
  : process.env.CARELY_GUEST_ACCESS === "true";

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    ...(googleSignInEnabled ? [Google] : []),
    ...(guestSignInEnabled ? [Credentials({
      id: "guest",
      name: "Guest",
      credentials: {},
      authorize() {
        const id = crypto.randomUUID();
        return { id, name: "Carely guest", email: `guest-${id}@carely.invalid` };
      },
    })] : []),
  ],
});
