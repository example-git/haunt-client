import { shouldMerge, type Message } from "@haunt/core";
import type { Recovery } from "../dm-crypto/backup";
import { canonical } from "./crypto";

type Choice = "local" | "cloud" | undefined;

// The recovery file is one encrypted value on the wire. Its records have
// distinct identities, even when both devices changed the file in one pass.
export function mergeRecovery(
  localText: string,
  cloudText: string,
  choice: Choice,
  previousLocal?: unknown,
  previousCloud?: unknown,
) {
  const local: Recovery = JSON.parse(localText);
  const cloud: Recovery = JSON.parse(cloudText);
  if (local.version !== 1 || cloud.version !== 1)
    throw Error("Invalid DM recovery data");
  let conflict = false;
  let localHistory: Recovery | undefined, cloudHistory: Recovery | undefined;
  type Binding = Recovery["decoded" | "images" | "delivered"][number];
  function index<T extends Binding>(rows: T[]) {
    return new Map(rows.map((row) => [JSON.stringify(row.key), row]));
  }
  function bindings<T extends Binding>(
    kind: "decoded" | "images" | "delivered",
    local: T[],
    remote: T[],
  ) {
    const rows = index(remote);
    let priorLocal: Map<string, Binding> | undefined,
      priorCloud: Map<string, Binding> | undefined;
    for (const row of local) {
      const key = JSON.stringify(row.key);
      const other = rows.get(key);
      if (!other) rows.set(key, row);
      else if (canonical(row) !== canonical(other)) {
        if (
          !choice &&
          typeof previousLocal === "string" &&
          typeof previousCloud === "string"
        ) {
          localHistory ??= JSON.parse(previousLocal) as Recovery;
          cloudHistory ??= JSON.parse(previousCloud) as Recovery;
          priorLocal ??= index<Binding>(localHistory[kind]);
          priorCloud ??= index<Binding>(cloudHistory[kind]);
          // Imports retain existing immutable bindings. Honor a previously
          // accepted divergence when a different message starts a new sync.
          if (
            canonical(priorLocal.get(key)) === canonical(row) &&
            canonical(priorCloud.get(key)) === canonical(other)
          )
            continue;
        }
        if (!choice) conflict = true;
        if (choice === "local") rows.set(key, row);
      }
    }
    return [...rows.values()];
  }
  const accounts = new Map<string, Recovery["accounts"][number]>();
  for (const row of [...cloud.accounts, ...local.accounts]) {
    const key = JSON.stringify([row.scope, row.state.device]);
    // Only the owning device advances its active sending state. Never
    // overwrite that snapshot with a read-only copy from another client.
    if (!accounts.has(key) || !row.state.archive) accounts.set(key, row);
  }
  const messages = new Map<string, Map<string, Message>>();
  for (const batch of [...cloud.messages, ...local.messages]) {
    const rows = messages.get(batch.scope) ?? new Map<string, Message>();
    messages.set(batch.scope, rows);
    for (const row of batch.items) {
      const old = rows.get(row.id);
      if (
        !old ||
        (shouldMerge(old, row) &&
          (!shouldMerge(row, old) || canonical(row) > canonical(old)))
      )
        rows.set(row.id, row);
    }
  }
  const merged: Recovery = {
    version: 1,
    accounts: [...accounts.values()],
    decoded: bindings("decoded", local.decoded, cloud.decoded),
    images: bindings("images", local.images, cloud.images),
    delivered: bindings("delivered", local.delivered, cloud.delivered),
    messages: [...messages].map(([scope, rows]) => ({
      scope,
      items: [...rows.values()],
    })),
  };
  if (conflict) return undefined;
  return JSON.stringify(merged);
}
