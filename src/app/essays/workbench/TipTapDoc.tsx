import { useEffect } from 'react'
import type * as Y from 'yjs'
import type { Transaction } from '@tiptap/pm/state'
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react'
import { Placeholder } from '@tiptap/extensions'
import Collaboration from '@tiptap/extension-collaboration'
import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import {
  Bold as BoldIcon,
  Italic as ItalicIcon,
  Redo2,
  SpellCheck,
  Underline as UnderlineIcon,
  Undo2,
} from 'lucide-react'
import { BASE_EXTENSIONS } from '../../../lib/collab/schema'
import type { SupabaseYjsProvider } from '../../../lib/collab/provider'
import { cls } from '../../../lib/utils'
import { Highlights } from './highlights'
import { Spelling } from './spelling'
import { posToTextOffset } from './anchors'

/* A peer's caret color arrives over the (untrusted) awareness channel, so it is
   attacker-controlled. selectionRender interpolates it into a raw style-attribute
   string, where anything but a plain hex would be a CSS-injection / tracking-beacon
   sink (e.g. `#000;background-image:url(https://attacker/...)`). Accept only a
   6-digit hex; fall back to a neutral default otherwise. */
function safeColor(color: string | undefined): string {
  return color && /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#5c584c'
}

/* Own DOM + classes for carets so styling doesn't depend on library defaults. */
function caretRender(user: Record<string, string>) {
  const color = safeColor(user.color)
  const caret = document.createElement('span')
  caret.classList.add('yjs-caret')
  caret.style.borderColor = color
  const label = document.createElement('div')
  label.classList.add('yjs-caret-label')
  label.style.backgroundColor = color
  label.textContent = user.name
  caret.appendChild(label)
  return caret
}

function selectionRender(user: Record<string, string>) {
  return { style: `background-color: ${safeColor(user.color)}26`, class: 'yjs-selection' }
}

export interface SelectionInfo {
  from: number
  to: number
  textStart: number
  textEnd: number
  quote: string
}

/**
 * The writing surface: TipTap bound to the essay's Y.Doc (Collaboration owns
 * undo/redo per user), manuscript styling, decoration highlights, and a
 * minimal B/I/U toolbar. Everything stateful lives in EssayWorkbench — this
 * component reports selections/changes upward and exposes the editor.
 */
export default function TipTapDoc({
  ydoc,
  provider,
  caretUser,
  editable,
  placeholder,
  label,
  spellOn,
  onSpellToggle,
  onEditor,
  onDocChanged,
  onSelection,
}: {
  ydoc: Y.Doc
  provider?: SupabaseYjsProvider | null
  /** Replaces the provider's own `user` for everyone else, so it needs the id too (#221). */
  caretUser?: { id: string; name: string; color: string }
  editable: boolean
  placeholder: string
  /** The editor's accessible name (#138): the essay title, or "Essay text". */
  label: string
  /** Quad's checker. When off, the browser's own is handed back. */
  spellOn: boolean
  onSpellToggle: () => void
  onEditor: (editor: Editor | null) => void
  onDocChanged: (editor: Editor, transaction: Transaction) => void
  onSelection: (sel: SelectionInfo | null) => void
}) {
  const editor = useEditor(
    {
      // Create in an effect, not during render — the collab binding dispatches
      // transactions at creation, which would otherwise setState mid-render.
      immediatelyRender: false,
      extensions: [
        ...BASE_EXTENSIONS,
        Placeholder.configure({ placeholder }),
        Collaboration.configure({ document: ydoc }),
        ...(provider && provider.status === 'connected'
          ? [
              CollaborationCaret.configure({
                provider,
                user: caretUser ?? { name: 'Someone', color: '#5c584c' },
                render: caretRender,
                selectionRender,
              }),
            ]
          : []),
        Highlights,
        Spelling,
      ],
      editable,
      editorProps: {
        // The browser's own checker starts OFF, because Quad's is on by
        // default and two sets of squiggles over the same word is worse than
        // either alone. The effect below hands it back whenever Quad's is
        // turned off — `editorProps` is captured at creation (deps are
        // [ydoc, provider]) so a prop change can never reach this object.
        attributes: { class: 'doc-prose', spellcheck: 'false' },
      },
      onUpdate: ({ editor, transaction }) => onDocChanged(editor, transaction),
      onSelectionUpdate: ({ editor }) => {
        const { from, to, empty } = editor.state.selection
        if (empty || to - from < 3) {
          onSelection(null)
          return
        }
        const doc = editor.state.doc
        const textStart = posToTextOffset(doc, from)
        const textEnd = posToTextOffset(doc, to)
        if (textEnd - textStart < 3) {
          onSelection(null)
          return
        }
        onSelection({
          from,
          to,
          textStart,
          textEnd,
          quote: doc.textBetween(from, to, '\n', '\n'),
        })
      },
    },
    [ydoc, provider],
  )

  useEffect(() => {
    onEditor(editor ?? null)
    return () => onEditor(null)
  }, [editor, onEditor])

  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable)
  }, [editor, editable])

  /* Exactly one checker is ever on. Written straight to the DOM node because
     `editorProps.attributes` is frozen at editor creation — going through
     setOptions would rebuild the editor and drop the collab binding. */
  useEffect(() => {
    editor?.view.dom.setAttribute('spellcheck', spellOn ? 'false' : 'true')
  }, [editor, spellOn])

  /* The textbox needs a name (#138, WCAG 4.1.2). Same route as spellcheck: on
     the DOM node, so a title change never rebuilds the editor. */
  useEffect(() => {
    editor?.view.dom.setAttribute('aria-label', label)
  }, [editor, label])

  const marks = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e?.isActive('bold') ?? false,
      italic: e?.isActive('italic') ?? false,
      underline: e?.isActive('underline') ?? false,
      // The Yjs history is already here; there was simply no way to reach it
      // without a keyboard. One mis-tap on a phone spliced six paragraphs into
      // the wrong place and cost a tester sixty words.
      canUndo: e?.can().undo() ?? false,
      canRedo: e?.can().redo() ?? false,
    }),
  })

  return (
    <>
      {editable && editor && (
        <div className="doc-toolbar" role="toolbar" aria-label="Formatting">
          <button
            className="btn-icon"
            aria-label="Undo"
            disabled={!marks?.canUndo}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().undo().run()}
          >
            <Undo2 />
          </button>
          <button
            className="btn-icon"
            aria-label="Redo"
            disabled={!marks?.canRedo}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().redo().run()}
          >
            <Redo2 />
          </button>
          <span className="doc-toolbar-sep" aria-hidden />
          <button
            className={cls('btn-icon', spellOn && 'on')}
            aria-label="Check spelling"
            aria-pressed={spellOn}
            data-tip={spellOn ? 'Spell check on' : 'Spell check off'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onSpellToggle}
          >
            <SpellCheck />
          </button>
          <span className="doc-toolbar-sep" aria-hidden />
          <button
            className={cls('btn-icon', marks?.bold && 'on')}
            aria-label="Bold"
            aria-pressed={marks?.bold}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().toggleBold().run()}
          >
            <BoldIcon />
          </button>
          <button
            className={cls('btn-icon', marks?.italic && 'on')}
            aria-label="Italic"
            aria-pressed={marks?.italic}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().toggleItalic().run()}
          >
            <ItalicIcon />
          </button>
          <button
            className={cls('btn-icon', marks?.underline && 'on')}
            aria-label="Underline"
            aria-pressed={marks?.underline}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => editor.chain().focus().toggleUnderline().run()}
          >
            <UnderlineIcon />
          </button>
        </div>
      )}
      <EditorContent editor={editor} className="doc-scroll" />
    </>
  )
}
