import { SquarePlus } from "lucide-react";
import { useSyncExternalStore } from "react";

type InstallPrompt = Event & { prompt(): Promise<unknown> };
let pending: InstallPrompt | null = null;
const listeners = new Set<() => void>();

function setPrompt(next: InstallPrompt | null) {
  if (next === pending) return;
  pending = next;
  for (const changed of listeners) changed();
}

function subscribe(changed: () => void) {
  listeners.add(changed);
  return () => {
    listeners.delete(changed);
  };
}

export function listenForHomeScreenInstall() {
  const eligible = matchMedia(
    "(display-mode: browser) and (any-pointer: coarse)",
  );
  window.addEventListener("beforeinstallprompt", (event) => {
    if (
      !eligible.matches ||
      !("prompt" in event) ||
      typeof event.prompt !== "function"
    )
      return;
    event.preventDefault();
    setPrompt(event as InstallPrompt);
  });
  window.addEventListener("appinstalled", () => setPrompt(null));
  eligible.addEventListener("change", () => {
    if (!eligible.matches) setPrompt(null);
  });
}

export function HomeScreenShortcut({
  onError,
}: {
  onError: (message: string) => void;
}) {
  const prompt = useSyncExternalStore(subscribe, () => pending);
  if (!prompt) return null;
  return (
    <button
      type="button"
      className="icon"
      title="Add Haunt to Home Screen"
      aria-label="Add Haunt to Home Screen"
      onClick={() => {
        if (pending !== prompt) return;
        setPrompt(null);
        void prompt
          .prompt()
          .catch(() => onError("Couldn’t open the install prompt."));
      }}
    >
      <SquarePlus size={18} aria-hidden="true" />
    </button>
  );
}
