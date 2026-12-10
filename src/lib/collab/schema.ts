import { getSchema, type Extensions } from '@tiptap/core'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import Bold from '@tiptap/extension-bold'
import Italic from '@tiptap/extension-italic'
import Underline from '@tiptap/extension-underline'
import HardBreak from '@tiptap/extension-hard-break'

/**
 * The manuscript schema: paragraphs of plain prose with bold/italic/underline
 * (exactly what Common App accepts). Pasting from Word/Docs strips everything
 * else. The same restricted set feeds both the live editor and headless work
 * (bootstrap, frozen-draft rendering), so documents always agree on shape.
 */
export const BASE_EXTENSIONS: Extensions = [
  Document,
  Paragraph,
  Text,
  Bold,
  Italic,
  Underline,
  HardBreak,
]

export const editorSchema = getSchema(BASE_EXTENSIONS)
