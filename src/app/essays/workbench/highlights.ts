import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

export interface HighlightRange {
  from: number
  to: number
  cls: string
}

/** Widget rendered inline (tracked-change preview of a suggestion's replacement). */
export interface HighlightWidget {
  pos: number
  text: string
  cls: string
}

interface HighlightMeta {
  ranges: HighlightRange[]
  widgets: HighlightWidget[]
}

export const highlightsKey = new PluginKey<DecorationSet>('quad-highlights')

/**
 * Inline comment/suggestion highlights as ProseMirror decorations (replacing
 * the old transparent-backdrop <mark> trick). React pushes fresh ranges via
 * setHighlights(); between pushes the set maps through edits automatically.
 */
export const Highlights = Extension.create({
  name: 'quadHighlights',

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: highlightsKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, old) {
            const meta = tr.getMeta(highlightsKey) as HighlightMeta | undefined
            if (meta) {
              const max = tr.doc.content.size
              const decos = [
                ...meta.ranges
                  .filter((r) => r.from < r.to && r.from >= 0 && r.to <= max)
                  .map((r) => Decoration.inline(r.from, r.to, { class: r.cls })),
                ...meta.widgets
                  .filter((w) => w.pos >= 0 && w.pos <= max)
                  .map((w) =>
                    Decoration.widget(
                      w.pos,
                      () => {
                        const el = document.createElement('span')
                        el.className = w.cls
                        el.textContent = w.text
                        return el
                      },
                      { side: 1 },
                    ),
                  ),
              ]
              return DecorationSet.create(tr.doc, decos)
            }
            return old.map(tr.mapping, tr.doc)
          },
        },
        props: {
          decorations(state) {
            return highlightsKey.getState(state)
          },
        },
      }),
    ]
  },
})

export function setHighlights(
  view: { state: any; dispatch: (tr: any) => void },
  ranges: HighlightRange[],
  widgets: HighlightWidget[] = [],
) {
  view.dispatch(view.state.tr.setMeta(highlightsKey, { ranges, widgets }).setMeta('addToHistory', false))
}
