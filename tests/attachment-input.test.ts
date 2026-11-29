import { describe, expect, it, vi } from "vitest";
import { AttachmentDraft } from "../packages/browser/src/attachment-input";
import type { InstanceClient } from "@haunt/core";

const file = (name = "image.png", type = "image/png", size = 10) =>
  new File([new Uint8Array(size)], name, { type });
function fixture(dm = false, enabled = true) {
  const requests: {
    resolve: (value: any) => void;
    reject: (error: Error) => void;
    signal: AbortSignal;
    room: string;
  }[] = [];
  const upload = vi.fn(
    (room, _file, _name, signal) =>
      new Promise((resolve, reject) =>
        requests.push({ resolve, reject, signal, room }),
      ),
  );
  const instance = {
    upload,
    isDM: () => dm,
    account: {
      instance: {
        capabilities: ["attachments.text.v1"],
        limits: {
          image_max_bytes: 100,
          video_max_bytes: 200,
          dm: { images_enabled: enabled, image_max_bytes: 4096 },
        },
      },
    },
  } as unknown as InstanceClient;
  return { draft: new AttachmentDraft(instance, "room-a"), requests, upload };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
describe("attachment intake", () => {
  it.each(["", "application/octet-stream"])(
    "normalizes unspecified media types (%s) without changing the file",
    async (type) => {
      const { draft, upload } = fixture();
      const original = new File([new Uint8Array([1, 2, 3])], "clip.MP4", {
        type,
        lastModified: 12345,
      });
      draft.add([original, file("picture.png", type)]);
      expect(upload).toHaveBeenCalledTimes(2);
      const uploaded = upload.mock.calls[0][1] as File;
      expect(uploaded.type).toBe("video/mp4");
      expect(uploaded.name).toBe(original.name);
      expect(uploaded.lastModified).toBe(original.lastModified);
      expect(await uploaded.arrayBuffer()).toEqual(
        await original.arrayBuffer(),
      );
      expect(upload.mock.calls[1][1].type).toBe("image/png");
      draft.dispose();
    },
  );
  it("preserves limits and rejects unsupported types when inferring file extensions", () => {
    const { draft, upload } = fixture();
    draft.add([
      file("large.mp4", "application/octet-stream", 201),
      file("large.png", "application/octet-stream", 101),
      file("empty.mp4", "application/octet-stream", 0),
      file("unknown.bin", "application/octet-stream"),
      file("text.mp4", "text/plain"),
    ]);
    expect(upload).not.toHaveBeenCalled();
    expect(draft.getSnapshot().entries).toHaveLength(0);
    draft.dispose();
    const dm = fixture(true);
    dm.draft.add([
      file("clip.mp4", "application/octet-stream"),
      file("picture.png", "application/octet-stream"),
    ]);
    expect(dm.upload).toHaveBeenCalledTimes(1);
    expect(dm.upload.mock.calls[0][1].type).toBe("image/png");
    expect(dm.draft.getSnapshot().error).toContain("unsupported file type");
    dm.draft.dispose();
  });
  it("rejects video in DMs and honors disabled uploads for every intake source", () => {
    const active = fixture(true);
    active.draft.add([
      file("clip.mp4", "video/mp4"),
      file("pic.png", "image/png", 101),
    ]);
    expect(active.upload).toHaveBeenCalledTimes(1);
    expect(active.draft.getSnapshot().error).toContain("unsupported file type");
    active.draft.dispose();
    const disabled = fixture(true, false);
    disabled.draft.add([file()]);
    expect(disabled.upload).not.toHaveBeenCalled();
    expect(disabled.draft.getSnapshot().error).toContain("disabled");
    disabled.draft.dispose();
  });
  it.each([false, true])(
    "admits UTF-8 file extensions and rejects binaries and archives (DM %s)",
    (dm) => {
      const { draft, upload } = fixture(dm);
      draft.add([
        new File(["# test"], "readme.MD"),
        new File(["print(1)"], "demo.py"),
        file("app.exe", "application/octet-stream"),
        file("a.zip", "application/zip"),
      ]);
      expect(
        upload.mock.calls.map((call) => [call[1].name, call[1].type]),
      ).toEqual([
        ["readme.MD", "text/plain"],
        ["demo.py", "text/plain"],
      ]);
      draft.dispose();
    },
  );
  it("reserves slots across simultaneous sources and bounds uploads to two", async () => {
    const { draft, requests, upload } = fixture();
    draft.add(Array.from({ length: 6 }, () => file()));
    draft.add(Array.from({ length: 5 }, () => file()));
    expect(draft.getSnapshot().entries).toHaveLength(8);
    expect(draft.getSnapshot().error).toContain("up to 8");
    expect(upload).toHaveBeenCalledTimes(2);
    expect(draft.lock()).toBe(false);
    requests[1].resolve({ id: "second" });
    await settle();
    expect(upload).toHaveBeenCalledTimes(3);
    expect(draft.getSnapshot().entries[1].attachment?.id).toBe("second");
    draft.dispose();
  });
  it("validates all input sources, tolerates missing MIME, and releases failed slots", async () => {
    const { draft, requests, upload } = fixture();
    draft.add([
      file("huge.png", "image/png", 101),
      file("bad.exe", "application/octet-stream"),
      file("empty.png", "image/png", 0),
      file("camera.PNG", ""),
    ]);
    expect(draft.getSnapshot().entries).toHaveLength(1);
    expect(upload.mock.calls[0][1].type).toBe("image/png");
    requests[0].reject(Error("failed"));
    await settle();
    expect(draft.getSnapshot().entries).toHaveLength(0);
    draft.add([file()]);
    requests[1].resolve({ id: "ready" });
    await settle();
    expect(draft.lock()).toBe(true);
    draft.add([file()]);
    expect(draft.getSnapshot().entries).toHaveLength(1);
    draft.clear();
    draft.unlock();
    draft.add([file()]);
    expect(upload).toHaveBeenCalledTimes(3);
    draft.dispose();
  });
  it("cancels on conversation exit and ignores late results", async () => {
    const { draft, requests, upload } = fixture();
    draft.add([file(), file(), file()]);
    const listener = vi.fn();
    draft.subscribe(listener);
    draft.dispose();
    expect(
      requests.every(
        (request) => request.signal.aborted && request.room === "room-a",
      ),
    ).toBe(true);
    requests[0].resolve({ id: "too-late" });
    await settle();
    expect(listener).not.toHaveBeenCalled();
    expect(upload).toHaveBeenCalledTimes(2);
  });
});
