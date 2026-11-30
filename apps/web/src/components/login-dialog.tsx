"use client";

import Image from "next/image";
import { FcGoogle } from "react-icons/fc";

import { Button } from "@/components/ui/button";
import SmoothButton from "@/components/smoothui/smooth-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

export function LoginDialog({
  googleAction,
  guestAction,
  className,
  label = "Login",
}: {
  googleAction?: () => Promise<void>;
  guestAction?: () => Promise<void>;
  className?: string;
  label?: string;
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <SmoothButton
          variant="candy"
          color="green"
          className={`order-2 h-full px-3 md:order-none md:px-4 ${className ?? ""}`}
        >
          {label}
        </SmoothButton>
      </DialogTrigger>
      <DialogContent className="gap-6 p-6 sm:p-7">
        <Image src="/icon.svg" alt="" width={40} height={40} className="size-10" />
        <DialogHeader>
          <DialogTitle className="text-2xl font-semibold tracking-tight">
            Welcome to Carely
          </DialogTitle>
          <DialogDescription className="leading-6">
            {guestAction
              ? "Try Carely with sample guides, contacts, and reminders in a guest session."
              : googleAction
                ? "Sign in to set up care information and keep everything in one place."
                : "Sign-in is unavailable in this installation."}
          </DialogDescription>
        </DialogHeader>
        {(googleAction || guestAction) && (
          <div className="grid gap-3">
            {googleAction && (
              <form action={googleAction}>
                <Button type="submit" variant="outline" size="lg" className="w-full gap-3">
                  <FcGoogle className="size-5" aria-hidden="true" />
                  Continue with Google
                </Button>
              </form>
            )}
            {guestAction && (
              <form action={guestAction}>
                <Button type="submit" variant="outline" size="lg" className="w-full">
                  Continue as guest
                </Button>
              </form>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
