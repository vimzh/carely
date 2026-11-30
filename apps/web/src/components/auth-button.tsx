import Link from "next/link";

import { auth, googleSignInEnabled, guestSignInEnabled, signIn } from "@/auth";
import { LoginDialog } from "@/components/login-dialog";
import SmoothButton from "@/components/smoothui/smooth-button";

async function signInWith(provider: "google" | "guest", redirectTo: "/home" | "/try") {
  "use server";
  await signIn(provider, { redirectTo });
}

export async function AuthButton({
  authenticatedHref = "/home",
  className,
  label,
  signedOutRedirectTo = "/home",
}: {
  authenticatedHref?: "/home" | "/try";
  className?: string;
  label?: string;
  signedOutRedirectTo?: "/home" | "/try";
}) {
  const session = await auth();
  const buttonClassName = `order-2 h-full px-3 md:order-none md:px-4 ${className ?? ""}`;

  if (!session && guestSignInEnabled && signedOutRedirectTo === "/try") {
    return (
      <form action={signInWith.bind(null, "guest", signedOutRedirectTo)}>
        <SmoothButton type="submit" variant="candy" color="green" className={buttonClassName}>
          {label ?? "Test Carely"}
        </SmoothButton>
      </form>
    );
  }

  if (!session) return (
    <LoginDialog
      googleAction={googleSignInEnabled ? signInWith.bind(null, "google", signedOutRedirectTo) : undefined}
      guestAction={guestSignInEnabled ? signInWith.bind(null, "guest", signedOutRedirectTo) : undefined}
      className={className}
      label={label}
    />
  );

  return (
    <SmoothButton
      asChild
      variant="candy"
      color="green"
      className={buttonClassName}
    >
      <Link href={authenticatedHref}>{label ?? "Home"}</Link>
    </SmoothButton>
  );
}
