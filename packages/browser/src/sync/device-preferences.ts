// Capture choices belong to the hardware on which they were made. The
// server-keyed audioPlugins map contains portable plugin choices and tuning.
const hardwareFields = [
  "microphone",
  "audioOutput",
  "camera",
  "cameraAudio",
  "cameraModes",
  "screenMode",
  "automaticGainControl",
  "microphoneGain",
  "noiseGate",
  "noiseGateThreshold",
  "noiseSuppression",
  "noiseSuppressionNoticeShown",
] as const;
export const preferencesKey = "chatxo-client-preferences-v1";

export function portablePreferences(raw: string, local?: string | null) {
  const value = JSON.parse(raw);
  const device = JSON.parse(local || "{}");
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Invalid synced device preferences.");
  for (const key of hardwareFields) {
    delete value[key];
    if (device && Object.hasOwn(device, key)) value[key] = device[key];
  }
  return JSON.stringify(value);
}
