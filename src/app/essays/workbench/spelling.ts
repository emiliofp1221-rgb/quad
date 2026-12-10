import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

export interface SpellRange {
  from: number
  to: number
  cls: string
  /** Index into the findings array this set was built from. The click handler
      reads it back off the rendered span to know which finding was hit. */
  idx: number
}

interface SpellMeta {
  ranges: SpellRange[]
}

/**
 * Spelling squiggles as ProseMirror decorations.
 *
 * A SEPARATE plugin from `highlights.ts`, with its own key, and that is not a
 * stylistic choice. `setHighlights()` calls `DecorationSet.create(...)` — it
 * REPLACES the whole set — so pushing spelling through `highlightsKey` would
 * wipe every comment highlight, and the next comment recompute would wipe every
 * squiggle. ProseMirror merges the `decorations` prop across all plugins, so
 * two keys coexist for free and neither has to know about the other.
 *
 * Inline decorations only, never widgets: a widget wide enough to grow
 * scrollWidth once made ProseMirror's scrollIntoView() slide the essay sideways
 * off screen (see the note above `.doc-scroll`'s overflow-x rule in app.css).
 */
export const spellingKey = new PluginKey<DecorationSet>('quad-spelling')

export const Spelling = Extension.create({
  name: 'quadSpelling',

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: spellingKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, old) {
            const meta = tr.getMeta(spellingKey) as SpellMeta | undefined
            if (meta) {
              const max = tr.doc.content.size
              return DecorationSet.create(
                tr.doc,
                meta.ranges
                  .filter((r) => r.from < r.to && r.from >= 0 && r.to <= max)
                  .map((r) =>
                    Decoration.inline(r.from, r.to, {
                      class: r.cls,
                      'data-spell': String(r.idx),
                    }),
                  ),
              )
            }
            // Between pushes the set maps through edits, so a squiggle tracks
            // the word it is under while the writer keeps typing.
            return old.map(tr.mapping, tr.doc)
          },
        },
        props: {
          decorations(state) {
            return spellingKey.getState(state)
          },
        },
      }),
    ]
  },
})

export function setSpelling(view: EditorView, ranges: SpellRange[]): void {
  // `addToHistory: false` is required, not defensive: Collaboration owns
  // undo/redo here, and without this a squiggle refresh becomes an undo step —
  // the writer presses ctrl-Z and their own sentence does not come back.
  view.dispatch(view.state.tr.setMeta(spellingKey, { ranges }).setMeta('addToHistory', false))
}

/** Clear every squiggle (spell check turned off, version switched). */
export function clearSpelling(view: EditorView): void {
  setSpelling(view, [])
}
