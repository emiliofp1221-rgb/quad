import * as Y from 'yjs'
import { prosemirrorJSONToYXmlFragment } from 'y-prosemirror'
import { editorSchema } from './schema'

/** Origin tag for updates applied from the network/DB — never re-persisted. */
export const REMOTE_ORIGIN = 'quad-remote'

/** Yjs XmlFragment field TipTap's Collaboration extension binds to. */
export const DOC_FIELD = 'default'

/**
 * Constant clientID used only while building a bootstrap candidate, so two
 * clients racing to convert the same legacy plain-text essay produce
 * byte-identical CRDT ops (they merge as no-ops even before the RPC's
 * advisory lock picks a winner).
 */
const BOOTSTRAP_CLIENT_ID = 1

/* ---------- binary codecs (browser-safe, no Buffer) ---------- */

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(bin)
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** PostgREST returns bytea as "\x<hex>"; accept with or without the prefix. */
export function hexToBytes(hex: string): Uint8Array {
  const h = hex.startsWith('\\x') ? hex.slice(2) : hex
  const out = new Uint8Array(h.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16)
  return out
}

/** Literal accepted by PostgREST for bytea INSERT payloads. */
export function bytesToHexLiteral(bytes: Uint8Array): string {
  let h = '\\x'
  for (let i = 0; i < bytes.length; i++) h += bytes[i].toString(16).padStart(2, '0')
  return h
}

/* ---------- plain text <-> document ---------- */

/**
 * ProseMirror doc JSON for a legacy plain-text draft. Every line becomes a
 * paragraph (blank lines = empty paragraphs), which round-trips exactly with
 * the plain-text derivation in workbench/anchors.ts.
 */
export function plainTextToPMJson(text: string): Record<string, unknown> {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  return {
    type: 'doc',
    content: lines.map((line) =>
      line.length > 0
        ? { type: 'paragraph', content: [{ type: 'text', text: line }] }
        : { type: 'paragraph' },
    ),
  }
}

/**
 * Encoded Yjs state for a bootstrap candidate built from legacy plain text.
 * Uses the constant clientID (see above); the temp doc is discarded — the
 * live editor doc applies whichever state the init RPC returns as canonical.
 */
export function encodeBootstrapState(content: string): Uint8Array {
  const doc = new Y.Doc()
  doc.clientID = BOOTSTRAP_CLIENT_ID
  const frag = doc.getXmlFragment(DOC_FIELD)
  prosemirrorJSONToYXmlFragment(editorSchema, plainTextToPMJson(content), frag)
  const state = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return state
}
