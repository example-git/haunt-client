import { textAttachments } from "./generated/text-attachments.js";

export { textAttachments };
const extensions = new Set<string>(textAttachments.extensions);

export function textAttachmentName(name: string): boolean {
  const dot = name.lastIndexOf(".");
  return dot >= 0 && extensions.has(name.slice(dot).toLowerCase());
}

export function textAttachmentLimit(dmCiphertextLimit?: number) {
  return dmCiphertextLimit === undefined
    ? textAttachments.max_bytes
    : Math.max(0, Math.min(textAttachments.max_bytes, dmCiphertextLimit - 29));
}

export function validateTextAttachment(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > textAttachments.max_bytes)
    throw Error("Text attachments must be between 1 byte and 1 MiB.");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw Error("Text attachments must contain UTF-8 text.");
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(text))
    throw Error("This file contains binary data.");
}
