import { validateBackup, type ClientBackup } from "@haunt/core";
import {
  canonical,
  open,
  seal,
  syncPayloadBytes,
  syncBaselineBytes,
  version,
} from "./crypto";
import { portablePreferences, preferencesKey } from "./device-preferences";
import { mergeRecovery } from "./recovery-merge";
import { validateDMRecovery } from "../dm-crypto/backup";
import {
  loadSession,
  revisionAttempts,
  waitForRevisionRetry,
  saveSession,
  SyncError,
  SyncService,
  SyncSessionReplaced,
  type Session,
} from "./service";

type Values = Record<string, unknown>;
interface Baseline {
  local: Values;
  remote: Values;
  revision: number;
}
export class SyncConflict extends Error {
  scope?: string;
  constructor(readonly fields: string[]) {
    super(
      "Both devices changed " +
        fields
          .map((f) => f.split(":")[0])
          .filter((v, i, all) => all.indexOf(v) === i)
          .join(", ") +
        ". Choose which copy to keep.",
    );
  }
}
export function flatten(backup: ClientBackup): Values {
  const out: Values = {};
  for (const account of backup.accounts)
    out["account:" + account.instance.instance_id] = account;
  for (const server of backup.servers)
    out["server:" + JSON.stringify([server.origin, server.username])] = server;
  for (const [key, value] of Object.entries(backup.preferences))
    out["preference:" + key] = value;
  for (const [key, value] of Object.entries(backup.notificationSounds ?? {}))
    out["sound:" + key] = value;
  if (backup.customSound) out.customSound = backup.customSound;
  if (backup.dmRecovery) out.dmRecovery = backup.dmRecovery;
  return out;
}
export function inflate(values: Values): ClientBackup {
  const backup: ClientBackup = {
    version: 1,
    createdAt: new Date().toISOString(),
    accounts: [],
    servers: [],
    preferences: {},
    notificationSounds: {},
  };
  for (const [key, value] of Object.entries(values)) {
    if (key.startsWith("account:"))
      backup.accounts.push(value as ClientBackup["accounts"][number]);
    else if (key.startsWith("server:"))
      backup.servers.push(value as ClientBackup["servers"][number]);
    else if (key.startsWith("preference:"))
      backup.preferences[key.slice(11)] = value as string;
    else if (key.startsWith("sound:"))
      backup.notificationSounds![key.slice(6)] = value as NonNullable<
        ClientBackup["notificationSounds"]
      >[string];
    else if (key === "customSound")
      backup.customSound = value as ClientBackup["customSound"];
    else if (key === "dmRecovery") backup.dmRecovery = value as string;
    else throw Error("Invalid backup entry.");
  }
  return validateBackup(backup, syncPayloadBytes);
}
const same = (a: unknown, b: unknown) =>
  a === undefined || b === undefined ? a === b : canonical(a) === canonical(b);
function mergePreference(
  key: string,
  previousLocal: unknown,
  previousRemote: unknown,
  local: unknown,
  remote: unknown,
  choice?: "local" | "cloud",
): unknown {
  if (same(local, previousLocal) || same(local, remote)) return remote;
  if (same(remote, previousRemote)) return local;
  const object = (v: unknown): v is Values =>
    v !== null && typeof v === "object" && !Array.isArray(v);
  if (
    object(local) &&
    object(remote) &&
    (previousLocal === undefined || object(previousLocal)) &&
    (previousRemote === undefined || object(previousRemote))
  ) {
    const entries = new Map<string, unknown>();
    const field = (obj: Values | undefined, name: string) =>
      obj && Object.hasOwn(obj, name) ? obj[name] : undefined;
    for (const name of new Set([
      ...Object.keys(local),
      ...Object.keys(remote),
    ])) {
      const value = mergePreference(
        key,
        field(previousLocal, name),
        field(previousRemote, name),
        field(local, name),
        field(remote, name),
        choice,
      );
      if (value !== undefined) entries.set(name, value);
    }
    return Object.fromEntries(entries);
  }
  if (!choice) throw new SyncConflict([key]);
  return choice === "local" ? local : remote;
}
export function merge(
  base: Baseline,
  local: Values,
  remote: Values,
  choice?: "local" | "cloud",
): Values {
  const out: Values = {},
    conflicts: string[] = [];
  for (const key of new Set([
    ...Object.keys(base.local),
    ...Object.keys(base.remote),
    ...Object.keys(local),
    ...Object.keys(remote),
  ])) {
    const changedLocal = !same(local[key], base.local[key]),
      changedRemote = !same(remote[key], base.remote[key]);
    if (
      changedLocal &&
      changedRemote &&
      typeof local[key] === "string" &&
      typeof remote[key] === "string" &&
      key.startsWith("preference:") &&
      key !== "preference:chatxo-voice-sounds"
    ) {
      const parse = (value: unknown) =>
        typeof value === "string" ? JSON.parse(value) : undefined;
      out[key] = JSON.stringify(
        mergePreference(
          key,
          parse(base.local[key]),
          parse(base.remote[key]),
          parse(local[key]),
          parse(remote[key]),
          choice,
        ),
      );
      continue;
    }
    if (
      key === "dmRecovery" &&
      typeof local[key] === "string" &&
      typeof remote[key] === "string" &&
      local[key] !== remote[key] &&
      (changedLocal || changedRemote)
    ) {
      const recovery = mergeRecovery(
        local[key],
        remote[key],
        choice,
        base.local[key],
        base.remote[key],
      );
      if (recovery === undefined) conflicts.push(key);
      else out[key] = recovery;
      continue;
    }
    if (
      changedLocal &&
      changedRemote &&
      !choice &&
      key.startsWith("server:") &&
      local[key] &&
      remote[key]
    ) {
      const localServer = local[key] as ClientBackup["servers"][number];
      const remoteServer = remote[key] as ClientBackup["servers"][number];
      if (
        same({ ...localServer, lastUsed: 0 }, { ...remoteServer, lastUsed: 0 })
      ) {
        out[key] = {
          ...remoteServer,
          lastUsed: Math.max(localServer.lastUsed, remoteServer.lastUsed),
        };
        continue;
      }
    }
    const localAccount = key.startsWith("account:")
      ? (local[key] as ClientBackup["accounts"][number] | undefined)
      : undefined;
    const remoteAccount = key.startsWith("account:")
      ? (remote[key] as ClientBackup["accounts"][number] | undefined)
      : undefined;
    const independentSessions =
      localAccount &&
      remoteAccount &&
      localAccount.origin === remoteAccount.origin &&
      localAccount.instance.instance_id ===
        remoteAccount.instance.instance_id &&
      localAccount.login.user.id === remoteAccount.login.user.id;
    if (
      changedLocal &&
      changedRemote &&
      !same(local[key], remote[key]) &&
      !independentSessions &&
      !choice
    )
      conflicts.push(key);
    const value =
      changedLocal && (!changedRemote || choice !== "cloud")
        ? local[key]
        : remote[key];
    if (value !== undefined) out[key] = value;
  }
  if (conflicts.length) throw new SyncConflict(conflicts);
  return out;
}
export class SyncEngine {
  private running?: Promise<void>;
  warnings: string[] = [];
  constructor(
    readonly session: Session,
    readonly capture: (includeHistory?: boolean) => Promise<ClientBackup>,
    readonly apply: (value: ClientBackup) => Promise<void | string[]>,
    readonly mirror?: (
      service: SyncService,
      session: Session,
      value: ClientBackup,
      force: boolean,
      choice?: "local" | "cloud",
      choiceScope?: string,
    ) => Promise<void | string[]>,
    readonly persist: (value: Session) => Promise<void> = (value) =>
      saveSession(value, false),
    readonly syncHistory?: (
      service: SyncService,
      backup: ClientBackup,
      force: boolean,
      choice?: "local" | "cloud",
    ) => Promise<void>,
  ) {}
  sync(
    choice?: "local" | "cloud",
    force = false,
    choiceScope = this.session.scope,
  ) {
    if (this.running) return this.running;
    const perform = () =>
      this.run(choice, force, choiceScope).catch((error) => {
        if (error instanceof SyncConflict) error.scope ??= this.session.scope;
        throw error;
      });
    this.running = (
      globalThis.navigator?.locks
        ? navigator.locks.request(
            "haunt-sync:" +
              this.session.account +
              ":" +
              this.session.device +
              ":" +
              this.session.scope,
            perform,
          )
        : perform()
    ).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }
  private async run(
    choice: "local" | "cloud" | undefined,
    force: boolean,
    choiceScope: string,
  ) {
    const session = this.session,
      service = new SyncService(session.issuer, session.portal);
    const active = await loadSession();
    if (
      !active ||
      active.device !== session.device ||
      active.token !== session.token ||
      active.account !== session.account ||
      active.issuer !== session.issuer
    )
      throw new SyncSessionReplaced();
    session.baseline =
      active.scope === session.scope
        ? active.baseline
        : active.serverBaselines?.[session.scope];
    session.serverBaselines = active.serverBaselines;
    const aad = [
      version,
      session.issuer,
      session.account,
      session.scope,
      "local-merge-history",
    ];
    const previous = session.baseline
      ? await open<Baseline>(
          session.backupKey,
          session.baseline,
          aad,
          syncBaselineBytes,
        )
      : undefined;
    const pref = "preference:" + preferencesKey;
    function removeHardware(values: Values) {
      if (typeof values[pref] === "string")
        values[pref] = portablePreferences(values[pref]);
    }
    if (previous) {
      removeHardware(previous.local);
      removeHardware(previous.remote);
    }
    const local = flatten(
      validateBackup(await this.capture(), syncPayloadBytes),
    );
    removeHardware(local);
    for (let attempt = 0; attempt < revisionAttempts; attempt++) {
      const cloud = await service.read<ClientBackup>(session);
      if (previous && cloud.revision < previous.revision)
        throw Error(
          "The sync service returned an older backup. Restore was stopped.",
        );
      const remote = cloud.value
        ? flatten(validateBackup(cloud.value, syncPayloadBytes))
        : {};
      const oldPrefs = remote[pref];
      removeHardware(remote);
      // On first sign-in, prefer cloud settings for keys present on both
      // devices. Local-only keys and the contents of both DM caches survive.
      const baseline = previous ?? {
        local: Object.fromEntries(
          Object.keys(remote).map((key) => [key, local[key]]),
        ),
        remote: {},
        revision: cloud.revision,
      };
      const merged = merge(
        baseline,
        local,
        remote,
        choiceScope === session.scope ? choice : undefined,
      );
      if (this.syncHistory) {
        const backup = inflate(merged);
        await this.syncHistory(
          service,
          backup,
          force,
          choiceScope === session.scope ? choice : undefined,
        );
        if (backup.dmRecovery !== undefined)
          merged.dmRecovery = backup.dmRecovery;
      }
      let revision = cloud.revision;
      if (force || oldPrefs !== remote[pref] || !same(merged, remote)) {
        if (
          typeof merged.dmRecovery === "string" &&
          merged.dmRecovery !== remote.dmRecovery
        )
          await validateDMRecovery(
            merged.dmRecovery,
            undefined,
            syncPayloadBytes,
          );
        try {
          revision = (
            await service.write(session, inflate(merged), cloud.revision)
          ).revision;
        } catch (error) {
          if (
            error instanceof SyncError &&
            error.code === "revision_conflict"
          ) {
            await waitForRevisionRetry(attempt);
            continue;
          }
          throw error;
        }
      }
      const value = inflate(merged);
      this.warnings = (await this.apply(value)) ?? [];
      const captured = flatten(await this.capture(false));
      removeHardware(captured);
      // Messages may arrive during the network round trip. Only acknowledge
      // recovery data included in this pass so the next pass picks them up.
      if (local.dmRecovery !== undefined)
        captured.dmRecovery = local.dmRecovery;
      else delete captured.dmRecovery;
      // A freshly restored account has a new independent credential. Publish it
      // on the next pass so backup access does not depend on the old device.
      for (const key of Object.keys(merged))
        if (
          key.startsWith("account:") &&
          local[key] === undefined &&
          captured[key] !== undefined
        )
          captured[key] = merged[key];
      session.baseline = await seal(
        session.backupKey,
        { local: captured, remote: merged, revision },
        aad,
        syncBaselineBytes,
      );
      await this.persist(session);
      if (this.mirror)
        this.warnings.push(
          ...((await this.mirror(
            service,
            session,
            value,
            force,
            choice,
            choiceScope,
          )) ?? []),
        );
      return;
    }
    throw Error(
      "Another device keeps updating this backup. Try again shortly.",
    );
  }
}
