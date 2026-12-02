import {
  canSelectAudioOutput,
  selectAudioOutput,
} from "@haunt/browser/audio-output";
import { getPreferences, setPreferences } from "@haunt/browser/preferences";

export async function requestCaptureAccess(kind: "audio" | "video") {
  if (!navigator.mediaDevices?.getUserMedia)
    throw Error(
      "Device selection needs the desktop app or a browser on HTTPS or localhost.",
    );
  const stream = await navigator.mediaDevices.getUserMedia(
    kind === "audio"
      ? {
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        }
      : { video: true },
  );
  for (const track of stream.getTracks()) track.stop();
}

async function permission(name: "microphone" | "camera" | "speaker-selection") {
  try {
    return (await navigator.permissions.query({ name: name as PermissionName }))
      .state;
  } catch {
    // Some browsers expose the capture API without the permission descriptor.
    return undefined;
  }
}

function onActivation(action: () => Promise<void>) {
  const activate = (event: Event) => {
    if (!event.isTrusted) return;
    document.removeEventListener("click", activate, true);
    void action().catch(() => {});
  };
  document.addEventListener("click", activate, true);
}

export async function requestStandaloneDeviceAccess() {
  const devices = navigator.mediaDevices;
  if (!devices || !window.isSecureContext) return;
  if (document.visibilityState === "hidden") {
    document.addEventListener(
      "visibilitychange",
      () => void requestStandaloneDeviceAccess(),
      { once: true },
    );
    return;
  }
  for (const kind of ["audio", "video"] as const) {
    const name = kind === "audio" ? "microphone" : "camera";
    const state = await permission(name);
    if (state === "granted" || state === "denied") continue;
    try {
      await requestCaptureAccess(kind);
    } catch (error) {
      // Missing hardware or denial for one input must not block the other.
      if (
        error instanceof DOMException &&
        error.name === "NotAllowedError" &&
        (await permission(name)) === "prompt"
      )
        onActivation(() => requestCaptureAccess(kind));
    }
  }
  // Default playback needs no grant. Restoring a specific output can require
  // a new browser grant and the output picker must run within a user gesture.
  const saved = getPreferences().audioOutput;
  if (
    !saved ||
    !canSelectAudioOutput() ||
    (await permission("speaker-selection")) === "denied"
  )
    return;
  const known = await devices.enumerateDevices().catch(() => []);
  if (!known.some((d) => d.kind === "audiooutput" && d.deviceId === saved))
    onActivation(async () => {
      if (getPreferences().audioOutput !== saved) return;
      const device = await selectAudioOutput();
      if (device && getPreferences().audioOutput === saved)
        setPreferences({ audioOutput: device.deviceId });
    });
}
