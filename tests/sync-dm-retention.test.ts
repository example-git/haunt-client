import "fake-indexeddb/auto";
import { expect, it, vi } from "vitest";
import type { ClientBackup, Message } from "@haunt/core";
import type { Recovery } from "../packages/browser/src/dm-crypto/backup";
import { IndexedDBStore } from "../packages/browser/src/storage";
import {
  collectDMBuckets,
  syncDMHistory,
} from "../packages/browser/src/sync/dm-history";
import {
  loadSession,
  SyncService,
  type Session,
} from "../packages/browser/src/sync/service";
vi.mock("../packages/browser/src/sync/service", async (original) => ({
  ...(await original<typeof import("../packages/browser/src/sync/service")>()),
  loadSession: vi.fn(),
}));
vi.mock("../packages/browser/src/dm-crypto/engine", async (original) => ({
  ...(await original<
    typeof import("../packages/browser/src/dm-crypto/engine")
  >()),
  engine: vi.fn(async () => ({})),
}));

it("migrates DM text and its image secret together, retaining key and replay state", async () => {
  const session = {
    scope: "full",
    device: "this",
    account: "me",
    issuer: "https://sync.test",
    token: "token",
  } as Session;
  vi.mocked(loadSession).mockResolvedValue(session);
  const service = new SyncService(session.issuer);
  const store = new IndexedDBStore(crypto.randomUUID());
  const uuid = () => crypto.randomUUID();
  const device = uuid(),
    scope = JSON.stringify(["community", uuid()]),
    author = uuid(),
    conversation = uuid(),
    request = uuid();
  const image = {
    id: uuid(),
    token: uuid(),
    key: btoa("a".repeat(32)),
    type: "image/jpeg",
    name: "photo.jpg",
    bytes: 512,
    conversation,
    author,
  };
  const m: Message = {
    id: uuid(),
    conversation_id: conversation,
    request_id: request,
    author_id: author,
    seq: 42,
    body: "picture",
    deleted: false,
    attachment_ids: [image.id],
    created_at: "2026-12-01T01:01:00Z",
    edited_at: null,
  };
  const legacy: Recovery = {
    version: 1,
    accounts: [
      {
        scope,
        state: {
          version: 1,
          device,
          engine: { identity: JSON.stringify([...JSON.parse(scope), device]) },
          groups: {},
          pins: {},
        } as Recovery["accounts"][number]["state"],
      },
    ],
    messages: [{ scope, items: [m] }],
    images: [{ key: [scope, image.id], value: image }],
    decoded: [],
    delivered: [{ key: [scope, author + ":" + request], value: m.id }],
  };
  const backup = { dmRecovery: JSON.stringify(legacy) } as ClientBackup;
  const changes = vi
    .spyOn(service, "archiveChanges")
    .mockResolvedValue({ cursor: 0, through: 0, entries: [] });
  const read = vi.spyOn(service, "read").mockResolvedValue({ revision: 0 });
  const write = vi
    .spyOn(service, "write")
    .mockResolvedValue({ revision: 1, sequence: 1 });
  try {
    await syncDMHistory(session, service, store, backup, undefined, false);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][1]).toMatchObject({
      time: Date.parse(m.created_at),
      rows: {
        messages: legacy.messages,
        images: legacy.images,
        accounts: [],
        delivered: [],
      },
    });
    expect(JSON.parse(backup.dmRecovery!)).toEqual({
      ...legacy,
      messages: [],
      images: [],
    });
    read.mockResolvedValue({
      revision: 2,
      sequence: 2,
      evicted: true,
      prunedThrough: Date.parse(m.created_at),
    });
    changes.mockResolvedValue({ cursor: 2, through: 2, entries: [] });
    write.mockClear();
    const captured = collectDMBuckets();
    captured.message(scope, m);
    captured.image(legacy.images[0]);
    await syncDMHistory(session, service, store, backup, captured, true);
    await syncDMHistory(session, service, store, backup, captured, false);
    expect(write).not.toHaveBeenCalled();
    expect(legacy.images).toHaveLength(1);
  } finally {
    await store.close();
  }
});
