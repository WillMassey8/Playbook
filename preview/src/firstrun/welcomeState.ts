import { useEffect, useState } from "react";

declare global { interface Window { __pbWelcomeOpen?: boolean } }

/** The "You're in" pop-up is open (the tour waits behind it). */
export function setWelcomeOpen(open: boolean) {
  window.__pbWelcomeOpen = open;
  window.dispatchEvent(new CustomEvent("pb-welcome-aboard", { detail: { open } }));
}

export function useWelcomeOpen(): boolean {
  const [open, setOpen] = useState(() => typeof window !== "undefined" && !!window.__pbWelcomeOpen);
  useEffect(() => {
    const on = (e: Event) => setOpen(!!(e as CustomEvent<{ open: boolean }>).detail?.open);
    window.addEventListener("pb-welcome-aboard", on as EventListener);
    return () => window.removeEventListener("pb-welcome-aboard", on as EventListener);
  }, []);
  return open;
}
