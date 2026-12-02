import { useState, useSyncExternalStore } from "react";
import { enablePopups, popupPermission } from "@haunt/browser/notifications";
import {
  getPreferences,
  setPreferences,
  subscribePreferences,
} from "@haunt/browser/preferences";

let dismissedThisLaunch = false;

export function WebNotificationPrompt({
  onError,
}: {
  onError: (message: string) => void;
}) {
  const prefs = useSyncExternalStore(subscribePreferences, getPreferences);
  const [dismissed, setDismissed] = useState(dismissedThisLaunch);
  if (
    dismissed ||
    !prefs.enabled ||
    popupPermission() !== "default" ||
    typeof Notification.requestPermission !== "function"
  )
    return null;
  const dismiss = () => {
    dismissedThisLaunch = true;
    setDismissed(true);
  };
  const enable = async () => {
    try {
      const grant = enablePopups();
      dismiss();
      await grant;
      setPreferences({ desktopPopups: true });
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "Could not enable notifications.",
      );
    }
  };
  return (
    <div className="toast">
      <button className="primary" onClick={() => void enable()}>
        Enable notifications
      </button>
      <button onClick={dismiss}>Not now</button>
    </div>
  );
}
