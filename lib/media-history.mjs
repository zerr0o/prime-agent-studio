// Lean projection of a conversation for the Media panel, and the lookup of one
// inline image attachment.
//
// Why: the media index of the browser (public/media-index.js) needs the WHOLE
// conversation to list what the user attached, but a full history page carries
// the base64 of every inline image. Measured on a real 739-message
// conversation: 38.9 MB of history, 36.2 MB of it attachment bytes, so the
// first media of the user sat five scroll-loads deep and never appeared. The
// same conversation projected here is 0.37 MB, a hundred times lighter, and
// the panel indexes it in one or two requests.
//
// What stays: exactly the fields the browser index reads (id, role, timestamp,
// text, thinking, attachments). Tools, usage, model, errors and every other
// transport field are dropped. Attachments keep their metadata only; their
// bytes stay one request away (GET /api/session-attachments/image for inline
// images, GET /api/files/<id> for uploads).
//
// The `key` of an inline image reproduces, byte for byte, the identity the
// browser computes from the base64 it already has (mime, length, first 32
// characters). A picture seen live and the same picture read back from saved
// history therefore collapse into ONE gallery entry instead of two.

// Characters of the base64 head that enter the identity of an inline image.
// Must equal public/media-index.js (unit-tested).
export const MEDIA_IMAGE_KEY_HEAD = 32;
// Image formats Studio accepts in a message (lib/images.mjs). An inline
// attachment is served with its declared type only when it is one of them.
export const MEDIA_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const text = (value, max = 240) => (typeof value === 'string' ? value.slice(0, max) : '');

// Exact byte length of a base64 payload, without decoding it: a page of a
// conversation would otherwise rebuild every picture just to size it.
export const base64Bytes = (data) =>
  Math.max(0, Math.floor((data.length * 3) / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0));

export function mediaImageKey(mimeType, data) {
  return `${text(mimeType, 120) || 'image'}:${data.length}:${data.slice(0, MEDIA_IMAGE_KEY_HEAD)}`;
}

// One attachment, without its bytes. `index` is the slot in the message, which
// is what the image route takes and what the browser matches a transcript
// picture against.
export function mediaAttachment(attachment, index, { sessionId = '', messageId = '' } = {}) {
  if (!attachment || typeof attachment !== 'object') return null;
  const { data, ...rest } = attachment;
  const projected = { ...rest, index };
  if (attachment.type !== 'image' || typeof data !== 'string' || !data) return projected;
  projected.key = mediaImageKey(attachment.mimeType, data);
  // Bytes are addressable only when the message can be found again.
  if (sessionId && messageId)
    projected.url = `/api/session-attachments/image?${new URLSearchParams({
      id: sessionId,
      message: messageId,
      index: String(index),
    })}`;
  if (!Number.isSafeInteger(projected.size)) projected.size = base64Bytes(data);
  return projected;
}

export function mediaHistoryMessages(sessionId, messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((message) => message && typeof message === 'object')
    .map((message) => ({
      id: message.id ?? null,
      role: message.role ?? null,
      timestamp: message.timestamp ?? null,
      text: typeof message.text === 'string' ? message.text : '',
      ...(typeof message.thinking === 'string' && message.thinking ? { thinking: message.thinking } : {}),
      attachments: (Array.isArray(message.attachments) ? message.attachments : [])
        .map((attachment, index) =>
          mediaAttachment(attachment, index, {
            sessionId,
            messageId: typeof message.id === 'string' ? message.id : '',
          }),
        )
        .filter(Boolean),
    }));
}

// Bytes of one inline image attachment of a saved conversation, found by the
// message id and the attachment slot the projection published. Returns null
// when the message, the slot, the kind or the declared format does not match,
// so the route answers 404 instead of guessing.
export function findMediaImage(history, { messageId, index }) {
  // Plain digits only: a missing parameter (null), an empty string or an
  // exponent form must never be read as the first slot.
  const slot = typeof index === 'number' ? index : /^\d{1,4}$/.test(index) ? Number(index) : NaN;
  if (!Number.isSafeInteger(slot) || slot < 0 || slot > 1000) return null;
  if (typeof messageId !== 'string' || !messageId) return null;
  const message = (Array.isArray(history?.messages) ? history.messages : []).find(
    (entry) => entry?.id === messageId,
  );
  const attachment = Array.isArray(message?.attachments) ? message.attachments[slot] : null;
  if (!attachment || attachment.type !== 'image' || typeof attachment.data !== 'string') return null;
  if (!MEDIA_IMAGE_TYPES.has(attachment.mimeType)) return null;
  const bytes = Buffer.from(attachment.data, 'base64');
  if (!bytes.length) return null;
  return { type: attachment.mimeType, data: bytes };
}
