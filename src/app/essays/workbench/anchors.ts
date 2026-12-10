import type { Node as PMNode } from '@tiptap/pm/model'
import type { EditorState } from '@tiptap/pm/state'
import * as Y from 'yjs'
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from 'y-prosemirror'
import { base64ToBytes, bytesToBase64 } from '../../../lib/collab/ydoc'

/**
 * Anchor v2: the legacy quote/prefix/suffix plus serialized Yjs relative
 * positions (`ys`/`ye`), which map exactly through concurrent edits. The
 * quote remains the fallback (and the display), so v1 anchors keep working.
 */
export interface AnchorV2 {
  quote: string
  prefix?: string
  suffix?: string
  ys?: string
  ye?: string
  v?: number
}

/** Capture relative positions for a selection; null when the doc isn't collab-bound. */
export function captureRelPositions(
  state: EditorState,
  from: number,
  to: number,
): { ys: string; ye: string } | null {
  const ystate = ySyncPluginKey.getState(state)
  if (!ystate?.binding) return null
  try {
    const rs = absolutePositionToRelativePosition(from, ystate.type, ystate.binding.mapping)
    const re = absolutePositionToRelativePosition(to, ystate.type, ystate.binding.mapping)
    if (!rs || !re) return null
    return {
      ys: bytesToBase64(Y.encodeRelativePosition(rs)),
      ye: bytesToBase64(Y.encodeRelativePosition(re)),
    }
  } catch {
    return null
  }
}

/** Resolve stored relative positions against the current doc; null → caller falls back to quote. */
export function resolveRelPositions(state: EditorState, anchor: AnchorV2): [number, number] | null {
  if (!anchor.ys || !anchor.ye) return null
  const ystate = ySyncPluginKey.getState(state)
  if (!ystate?.binding) return null
  try {
    const from = relativePositionToAbsolutePosition(
      ystate.doc,
      ystate.type,
      Y.decodeRelativePosition(base64ToBytes(anchor.ys)),
      ystate.binding.mapping,
    )
    const to = relativePositionToAbsolutePosition(
      ystate.doc,
      ystate.type,
      Y.decodeRelativePosition(base64ToBytes(anchor.ye)),
      ystate.binding.mapping,
    )
    if (from == null || to == null || to <= from) return null
    return [from, to]
  } catch {
    return null
  }
}

/**
 * Plain-text convention shared across the essay feature: block boundary = one
 * '\n', hard break = one '\n'. essays.content, comment anchors (quote /
 * prefix / suffix), word counts, and version diffs all use this derivation,
 * so a legacy draft converted via plainTextToPMJson round-trips unchanged.
 */

export function plainTextFromDoc(doc: PMNode): string {
  const parts: string[] = []
  doc.forEach((block) => {
    let text = ''
    block.forEach((inline) => {
      if (inline.isText) text += inline.text ?? ''
      else if (inline.type.name === 'hardBreak') text += '\n'
    })
    parts.push(text)
  })
  return parts.join('\n')
}

/**
 * Map an offset in the derived plain text to a ProseMirror position.
 * Clamps into the document; returns the end position for offsets past it.
 */
export function textOffsetToPos(doc: PMNode, offset: number): number {
  let remaining = Math.max(0, offset)
  let pos = 0
  let result: number | null = null
  let firstBlock = true

  doc.forEach((block, blockOffset) => {
    if (result != null) return
    if (!firstBlock) {
      if (remaining === 0) {
        // Landing exactly on the separator: position at the start of this block.
        result = blockOffset + 1
        return
      }
      remaining -= 1 // consume the '\n' between blocks
    }
    firstBlock = false

    let inlinePos = blockOffset + 1
    block.forEach((inline) => {
      if (result != null) return
      const len = inline.isText ? (inline.text?.length ?? 0) : inline.type.name === 'hardBreak' ? 1 : 0
      if (remaining <= len) {
        result =
          inline.isText || len === 0
            ? inlinePos + remaining
            : remaining === 0
              ? inlinePos
              : inlinePos + inline.nodeSize
        remaining = 0
        return
      }
      remaining -= len
      inlinePos += inline.nodeSize
    })
    if (result == null && remaining === 0) {
      result = blockOffset + block.nodeSize - 1 // end of this block's content
    }
    pos = blockOffset + block.nodeSize
  })

  return result ?? Math.max(1, pos - 1)
}

/** Inverse of textOffsetToPos: ProseMirror position -> plain-text offset. */
export function posToTextOffset(doc: PMNode, pos: number): number {
  let offset = 0
  let done = false
  let firstBlock = true

  doc.forEach((block, blockOffset) => {
    if (done) return
    const blockStart = blockOffset + 1
    const blockEnd = blockOffset + block.nodeSize - 1
    if (!firstBlock) {
      if (pos <= blockOffset) {
        done = true
        return
      }
      offset += 1 // the '\n' between blocks
    }
    firstBlock = false
    if (pos < blockStart) {
      done = true
      return
    }
    let inlinePos = blockStart
    block.forEach((inline) => {
      if (done) return
      const len = inline.isText ? (inline.text?.length ?? 0) : inline.type.name === 'hardBreak' ? 1 : 0
      const inlineEnd = inlinePos + inline.nodeSize
      if (pos < inlineEnd) {
        offset += inline.isText ? Math.max(0, pos - inlinePos) : 0
        done = true
        return
      }
      offset += len
      inlinePos = inlineEnd
    })
    if (!done && pos <= blockEnd + 1) done = true
  })

  return offset
}
