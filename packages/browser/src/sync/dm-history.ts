import {
  accountScope,
  archivePart,
  type ClientBackup,
  type Message,
} from "@haunt/core";
import {
  importDMRecovery,
  validateDMRecovery,
  type Recovery,
  type HistoryCollector,
} from "../dm-crypto/backup";
import type { IndexedDBStore } from "../storage";
import { canonical, digest, syncPayloadBytes } from "./crypto";
import { SyncConflict } from "./engine";
import { mergeRecovery } from "./recovery-merge";
import {
  loadSession,
  revisionAttempts,
  SyncError,
  SyncService,
  SyncSessionReplaced,
  waitForRevisionRetry,
  type Session,
} from "./service";

function empty(): Recovery {
  return {
    version: 1,
    accounts: [],
    decoded: [],
    delivered: [],
    images: [],
    messages: [],
  };
}
type Bucket = { key: string; time: number; rows: Recovery };

// Group message text, decoded bindings and image secrets by their original
// message, across edits. The service sees only an opaque bucket ID and age.
export function collectDMBuckets(maximum = syncPayloadBytes) {
  const groups = new Map<string, Bucket>();
  const sizes = new Map<Bucket, number>();
  const requests = new Map<string, Bucket>(),
    messages = new Map<string, Bucket>(),
    images = new Map<string, Bucket>();
  const key = (scope: string, id: string) => JSON.stringify([scope, id]);
  const encoder = new TextEncoder();
  let bytes = 0;
  function trim() {
    if (bytes <= maximum) return;
    const ordered = [...groups.values()].sort(
      (a, b) => a.time - b.time || a.key.localeCompare(b.key),
    );
    for (const item of ordered) {
      groups.delete(item.key);
      bytes -= sizes.get(item)!;
      sizes.delete(item);
      if (bytes <= maximum) break;
    }
    for (const index of [requests, messages, images])
      for (const [key, item] of index) if (!sizes.has(item)) index.delete(key);
  }
  function group(
    scope: string,
    conversation: string,
    range: string | number,
    time: number,
  ) {
    const id = JSON.stringify([scope, conversation, range, time]);
    let item = groups.get(id);
    if (!item) {
      item = { key: id, time, rows: empty() };
      const overhead = encoder.encode(JSON.stringify(item)).length;
      groups.set(id, item);
      sizes.set(item, overhead);
      bytes += overhead;
    }
    return item;
  }
  function count(item: Bucket, row: unknown) {
    const size = encoder.encode(JSON.stringify(row)).length + 1;
    bytes += size;
    sizes.set(item, sizes.get(item)! + size);
    // Trim in batches while walking IndexedDB so large local histories stay bounded.
    if (bytes > maximum + Math.min(maximum / 10, 1024 * 1024)) trim();
  }
  const collector: HistoryCollector = {
    message(scope: string, m: Message) {
      const time = Math.max(
        0,
        Math.floor(Date.parse(m.created_at) / 60000) * 60000,
      );
      const item = group(scope, m.conversation_id, archivePart(m.seq), time);
      if (!item.rows.messages.length)
        item.rows.messages.push({ scope, items: [] });
      item.rows.messages[0].items.push(m);
      requests.set(key(scope, m.request_id), item);
      messages.set(key(scope, m.id), item);
      for (const id of m.attachment_ids ?? []) images.set(key(scope, id), item);
      count(item, m);
    },
    decoded(row) {
      const [scope, hash] = row.key,
        p = row.value;
      const item =
        (p.edit && messages.get(key(scope, p.edit))) ||
        requests.get(key(scope, p.request)) ||
        group(scope, p.conversation, hash.slice(0, 3), 0);
      item.rows.decoded.push(row);
      for (const image of p.images) images.set(key(scope, image.id), item);
      count(item, row);
    },
    image(row) {
      const [scope, id] = row.key;
      const item =
        images.get(key(scope, id)) ??
        group(scope, row.value.conversation, id.slice(0, 3), 0);
      item.rows.images.push(row);
      count(item, row);
    },
  };
  return {
    ...collector,
    values() {
      trim();
      return groups.values();
    },
  };
}

export async function syncDMHistory(
  session: Session,
  service: SyncService,
  store: IndexedDBStore,
  backup: ClientBackup,
  local: ReturnType<typeof collectDMBuckets> | undefined,
  force: boolean,
  choice?: "local" | "cloud",
) {
  if (!backup.dmRecovery) return;
  const recovery = await validateDMRecovery(
    backup.dmRecovery,
    undefined,
    100 * 1024 * 1024,
  );
  const allowed = new Set(recovery.accounts.map((a) => a.scope));
  if (session.scope !== "full") {
    const scoped = new Set(
      backup.accounts
        .filter((a) => a.origin === session.origin)
        .map((a) => accountScope(a.instance.instance_id, a.login.user.id)),
    );
    if ([...allowed].some((scope) => !scoped.has(scope)))
      throw Error("Invalid DM history scope.");
  }
  const checkpoint = JSON.stringify([
    session.issuer,
    session.account,
    session.scope,
    "dm-history",
  ]);
  const prefix = "dm-chunk:" + session.scope + ":";
  const pending = new Map<string, { local?: Bucket; revision: number }>();
  // A legacy snapshot is kept intact until all of its history has been uploaded.
  const legacy = collectDMBuckets();
  for (const batch of recovery.messages)
    for (const row of batch.items) legacy.message(batch.scope, row);
  for (const row of recovery.decoded) legacy.decoded(row);
  for (const row of recovery.images) legacy.image(row);
  for (const source of [legacy, local])
    if (source) {
      for (const item of source.values()) {
        const name = prefix + (await digest(item.key));
        const prior = pending.get(name)?.local;
        if (prior) {
          const merged = mergeRecovery(
            JSON.stringify(item.rows),
            JSON.stringify(prior.rows),
            choice,
          );
          if (!merged) throw new SyncConflict(["dmRecovery"]);
          item.rows = JSON.parse(merged);
        }
        pending.set(name, { local: item, revision: 0 });
      }
    }
  const observedKey = checkpoint + ":observed";
  let observed = (await store.archiveSyncState(observedKey))?.revision ?? 0;
  const saved = await store.archiveSyncState(checkpoint);
  let cursor = force ? 0 : (saved?.revision ?? 0);
  let through: number | undefined;
  do {
    const page = await service.archiveChanges(session, cursor, through, "dm");
    through = page.through;
    if (through < Math.max(observed, saved?.revision ?? 0))
      throw Error("The synced DM history revision moved backwards.");
    for (const item of page.entries) {
      const entry = pending.get(item.scope) ?? { revision: 0 };
      entry.revision = item.revision;
      pending.set(item.scope, entry);
    }
    cursor = page.cursor;
  } while (cursor !== through);
  async function active() {
    const current = await loadSession();
    if (
      !current ||
      current.issuer !== session.issuer ||
      current.account !== session.account ||
      current.device !== session.device ||
      current.token !== session.token
    )
      throw new SyncSessionReplaced();
  }
  for (const [name, entry] of pending) {
    const stateKey = checkpoint + name;
    const state = await store.archiveSyncState(stateKey);
    const local = entry.local;
    const fingerprint = local ? await digest(canonical(local.rows)) : "";
    if (
      !force &&
      state &&
      state.revision >= entry.revision &&
      (!local ||
        state.digest === fingerprint ||
        (state.prunedThrough ?? -1) >= local.time)
    )
      continue;
    for (let attempt = 0; ; attempt++) {
      await active();
      const remote = await service.read<Bucket>(session, name);
      if (remote.revision < Math.max(entry.revision, state?.revision ?? 0))
        throw Error("The synced DM history revision moved backwards.");
      let revision = remote.revision,
        sequence = remote.sequence;
      let received: string | undefined;
      if (!remote.evicted) {
        let value = local;
        if (remote.value) {
          const cloud = remote.value;
          if (
            typeof cloud.key !== "string" ||
            prefix + (await digest(cloud.key)) !== name ||
            !Number.isSafeInteger(cloud.time) ||
            cloud.time < 0 ||
            cloud.rows?.accounts?.length ||
            cloud.rows?.delivered?.length
          )
            throw Error("Invalid synced DM history.");
          const text = JSON.stringify(cloud.rows);
          await validateDMRecovery(text, allowed);
          received = text;
          if (local) {
            const merged = mergeRecovery(
              JSON.stringify(local.rows),
              text,
              choice,
            );
            if (!merged) throw new SyncConflict(["dmRecovery"]);
            value = { ...local, rows: JSON.parse(merged) };
          }
        }
        if (
          value &&
          (!remote.value ||
            canonical(value.rows) !== canonical(remote.value.rows))
        ) {
          try {
            const result = await service.write(
              session,
              value,
              revision,
              name,
              session.backupKey,
              value.time,
            );
            if (result.revision !== revision + 1)
              throw Error("Invalid DM history revision.");
            revision = result.revision;
            sequence = result.sequence;
          } catch (err) {
            if (
              !(err instanceof SyncError && err.code === "revision_conflict") ||
              attempt + 1 >= revisionAttempts
            )
              throw err;
            await waitForRevisionRetry(attempt);
            continue;
          }
        }
      }
      if (!Number.isSafeInteger(sequence) || sequence! < 1)
        throw Error("Invalid DM history sequence.");
      observed = Math.max(observed, sequence!);
      await active();
      if (received) await importDMRecovery(received, store, allowed);
      await store.saveArchiveSyncStates([
        [
          stateKey,
          {
            revision,
            digest: fingerprint,
            prunedThrough: remote.prunedThrough,
          },
        ],
        [observedKey, { revision: observed, digest: "" }],
      ]);
      break;
    }
  }
  await active();
  await store.saveArchiveSyncState(checkpoint, {
    revision: through,
    digest: "",
  });
  backup.dmRecovery = JSON.stringify({
    ...recovery,
    decoded: [],
    images: [],
    messages: [],
  });
}
