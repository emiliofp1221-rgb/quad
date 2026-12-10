/* Brag sheets — the reflection a student writes so a teacher or counselor can
   write a specific, vivid recommendation letter. This module holds the built-in
   templates (shipped as constants, not DB rows) and the client-side PDF export.
   Custom, counselor-authored formats are `brag_sheet_templates` rows in the DB;
   both flow through the same fill page and the same PDF generator. */

import type { BragField, BragSheet } from './types'

export type BragCategory = 'general' | 'subject' | 'coach' | 'counselor'

export interface BuiltinBragTemplate {
  /** Stable key stored on the brag_sheets row (never change an existing one). */
  key: string
  name: string
  category: BragCategory
  /** Who it's for — shown on the card and printed on the PDF. */
  target: string
  description: string
  fields: BragField[]
}

export const BRAG_CATEGORY_LABELS: Record<BragCategory, string> = {
  general: 'Works for any teacher',
  subject: 'Tuned to a subject',
  coach: 'For a coach',
  counselor: 'For your counselor',
}

/* ------------------------------------------------------------------ *
 * Built-in templates
 * ------------------------------------------------------------------ */

export const BUILTIN_BRAG_TEMPLATES: BuiltinBragTemplate[] = [
  // ---- General: work for any teacher ----
  {
    key: 'classic',
    name: 'Classic brag sheet',
    category: 'general',
    target: 'Any teacher',
    description:
      'The all-rounder. Enough for a teacher in any subject to write a warm, specific letter.',
    fields: [
      {
        id: 'three_words',
        label: 'Three words that describe you',
        help: 'How would people who know you well sum you up?',
        type: 'short',
      },
      {
        id: 'proud',
        label: 'What accomplishment are you most proud of, and why?',
        type: 'long',
      },
      {
        id: 'challenge',
        label: 'Describe a challenge or setback you faced and how you handled it.',
        type: 'long',
      },
      {
        id: 'class_moment',
        label: 'A moment in this class (or with this teacher) that stuck with you',
        help: 'Something you said, made, argued, built, or finally figured out.',
        type: 'long',
      },
      {
        id: 'growth',
        label: 'How have you grown or changed during high school?',
        type: 'long',
      },
      {
        id: 'involvement',
        label: 'The activities, jobs, or responsibilities that matter most to you — and your role in each',
        type: 'long',
      },
      {
        id: 'goals',
        label: 'What do you want to study or do after high school, and why?',
        type: 'long',
      },
      {
        id: 'anything_else',
        label: "Anything else you'd like your recommender to know or mention?",
        type: 'long',
      },
      {
        id: 'colleges',
        label: "Colleges you're applying to",
        help: 'One per line — it helps the writer tailor the letter.',
        type: 'list',
      },
    ],
  },
  {
    key: 'quick',
    name: 'Quick brag sheet',
    category: 'general',
    target: 'Any teacher · about 5 minutes',
    description: 'Short and focused, for when a teacher just needs the essentials fast.',
    fields: [
      {
        id: 'three_words',
        label: 'Three words that describe you',
        type: 'short',
      },
      { id: 'proud', label: "One thing you're genuinely proud of", type: 'long' },
      {
        id: 'class_moment',
        label: 'A moment in this class that mattered to you',
        type: 'long',
      },
      { id: 'goals', label: 'What you want to study or do next', type: 'short' },
      {
        id: 'anything_else',
        label: 'Anything else they should be sure to mention',
        type: 'long',
      },
    ],
  },
  {
    key: 'reflective',
    name: 'Reflective brag sheet',
    category: 'general',
    target: 'Any teacher · character & growth',
    description:
      'Digs into who you are, not just what you did — best when you want a letter about character.',
    fields: [
      {
        id: 'values',
        label: 'What matters most to you, and where does that show up in your life?',
        type: 'long',
      },
      {
        id: 'adversity',
        label: "A hard thing you've moved through — what did it teach you?",
        type: 'long',
      },
      {
        id: 'proud_character',
        label: 'When have you been proud of who you were, not just what you achieved?',
        type: 'long',
      },
      {
        id: 'influence',
        label: 'Someone or something that shaped how you think',
        type: 'long',
      },
      {
        id: 'growth',
        label: "The biggest way you've changed since freshman year",
        type: 'long',
      },
      {
        id: 'see_you',
        label: 'How do you hope a teacher would describe your character?',
        type: 'long',
      },
      {
        id: 'anything_else',
        label: 'Anything else you want remembered',
        type: 'long',
      },
    ],
  },

  // ---- Subject-tuned ----
  {
    key: 'stem',
    name: 'STEM brag sheet',
    category: 'subject',
    target: 'Math & science teachers',
    description: 'For a letter from a math, science, CS, or engineering teacher.',
    fields: [
      {
        id: 'problem_loved',
        label: 'A problem, proof, or experiment you loved working on — what hooked you?',
        type: 'long',
      },
      {
        id: 'how_you_think',
        label: "How do you approach a problem you don't immediately know how to solve?",
        type: 'long',
      },
      {
        id: 'project',
        label: 'A lab, build, competition, or project you’re proud of — and your role in it',
        type: 'long',
      },
      {
        id: 'curiosity',
        label: "Something in math or science you've explored on your own, beyond class",
        type: 'long',
      },
      {
        id: 'struggle',
        label: 'A concept you struggled with and how you pushed through it',
        type: 'long',
      },
      {
        id: 'goals',
        label: 'The field you want to study, if you know it',
        type: 'short',
      },
      {
        id: 'anything_else',
        label: 'Anything else this teacher should mention',
        type: 'long',
      },
    ],
  },
  {
    key: 'humanities',
    name: 'Humanities brag sheet',
    category: 'subject',
    target: 'English, history & language teachers',
    description: 'For a letter from a teacher of reading, writing, argument, or language.',
    fields: [
      {
        id: 'text_that_changed',
        label: 'A book, essay, source, or idea that changed how you think',
        type: 'long',
      },
      {
        id: 'discussion',
        label: 'A class discussion or debate you remember — what was your take?',
        type: 'long',
      },
      {
        id: 'writing_growth',
        label: 'How has your writing or your analysis grown?',
        type: 'long',
      },
      {
        id: 'voice',
        label: "A piece of writing or an argument you're proud of",
        type: 'long',
      },
      {
        id: 'perspective',
        label: 'A time you changed your mind, or saw something a new way',
        type: 'long',
      },
      {
        id: 'goals',
        label: 'What you want to study or explore, if you know',
        type: 'short',
      },
      {
        id: 'anything_else',
        label: 'Anything else this teacher should mention',
        type: 'long',
      },
    ],
  },
  {
    key: 'arts',
    name: 'Arts brag sheet',
    category: 'subject',
    target: 'Visual, performing & music teachers',
    description: 'For a letter from an art, theater, music, dance, or film teacher.',
    fields: [
      {
        id: 'practice',
        label: 'Describe your artistic practice — what you create, and how you work',
        type: 'long',
      },
      {
        id: 'proud_piece',
        label: "A piece, performance, or project you're proud of",
        type: 'long',
      },
      {
        id: 'growth_artist',
        label: 'How have you grown as an artist or performer?',
        type: 'long',
      },
      {
        id: 'influences',
        label: 'Artists, works, or moments that influence you',
        type: 'long',
      },
      {
        id: 'discipline',
        label: 'What does showing up for your craft look like — rehearsals, revisions, practice?',
        type: 'long',
      },
      {
        id: 'highlights',
        label: 'Performances, shows, exhibitions, or roles',
        help: 'One per line.',
        type: 'list',
      },
      {
        id: 'anything_else',
        label: 'Anything else this teacher should mention',
        type: 'long',
      },
    ],
  },

  // ---- Coach ----
  {
    key: 'coach',
    name: 'Athletics brag sheet',
    category: 'coach',
    target: 'Coaches',
    description: 'For a letter from a coach — about leadership, character, and grit.',
    fields: [
      { id: 'sport_role', label: 'Your sport(s) and your position or role', type: 'short' },
      {
        id: 'leadership',
        label: 'How do you lead or lift the team, beyond your own play?',
        type: 'long',
      },
      {
        id: 'adversity',
        label: 'An injury, loss, or setback — how did you respond?',
        type: 'long',
      },
      {
        id: 'character',
        label: "Sportsmanship and character: a moment you're proud of",
        type: 'long',
      },
      {
        id: 'balance',
        label: 'How do you balance athletics with school and everything else?',
        type: 'long',
      },
      {
        id: 'defining',
        label: 'A defining game, season, or turning point',
        type: 'long',
      },
      {
        id: 'goals',
        label: "Do you hope to play in college? Anything a coach's letter should say",
        type: 'long',
      },
      {
        id: 'anything_else',
        label: 'Anything else Coach should mention',
        type: 'long',
      },
    ],
  },

  // ---- Counselor ----
  {
    key: 'counselor',
    name: 'Counselor brag sheet',
    category: 'counselor',
    target: "For your counselor's letter",
    description:
      'The wide-angle one your counselor uses for the school report — context, challenges, and the whole picture.',
    fields: [
      {
        id: 'context',
        label: 'Anything about your family, home, or circumstances your counselor should understand?',
        type: 'long',
      },
      {
        id: 'challenges',
        label: "The biggest challenges you've faced in high school",
        type: 'long',
      },
      {
        id: 'involvement',
        label: "How you've been involved across school and your community",
        type: 'long',
      },
      {
        id: 'academics',
        label: 'Your academic story — strengths, a class that changed you, a dip and why',
        type: 'long',
      },
      {
        id: 'growth',
        label: "How you've grown, and what you're most proud of",
        type: 'long',
      },
      {
        id: 'future',
        label: "What you're hoping for after high school",
        type: 'long',
      },
      {
        id: 'see_you',
        label: 'How do you hope your counselor describes you?',
        type: 'long',
      },
      {
        id: 'anything_else',
        label: 'Anything else that should be in your letter',
        type: 'long',
      },
    ],
  },
]

export function builtinTemplate(key: string | null | undefined): BuiltinBragTemplate | undefined {
  if (!key) return undefined
  return BUILTIN_BRAG_TEMPLATES.find((t) => t.key === key)
}

/** A blank field id for a freshly-added custom-template question. Randomness is
    only needed to keep sibling ids distinct within one editing session. */
export function newFieldId(): string {
  return 'f_' + Math.random().toString(36).slice(2, 9)
}

/* ------------------------------------------------------------------ *
 * PDF export
 * ------------------------------------------------------------------ */

/** Progress on a sheet — how many fields have an answer. */
export function bragProgress(sheet: Pick<BragSheet, 'fields' | 'answers'>): {
  answered: number
  total: number
} {
  const total = sheet.fields.length
  const answered = sheet.fields.filter((f) => (sheet.answers?.[f.id] ?? '').trim().length > 0).length
  return { answered, total }
}

/** Build a PDF of a filled brag sheet, entirely in the browser. jsPDF is a
    heavy-ish dependency, so it's dynamically imported here — it only loads when
    a student actually exports, never in the main bundle. Returns a PDF Blob
    ready for the vault upload or a direct download. */
export async function generateBragSheetPdf(
  sheet: Pick<BragSheet, 'title' | 'target' | 'recommender' | 'fields' | 'answers' | 'submitted_at'>,
  studentName: string,
): Promise<Blob> {
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'pt', format: 'letter' })
  const pageH = doc.internal.pageSize.getHeight()
  const pageW = doc.internal.pageSize.getWidth()
  const margin = 56
  const contentW = pageW - margin * 2
  let y = margin

  const room = (needed: number) => {
    if (y + needed > pageH - margin) {
      doc.addPage()
      y = margin
    }
  }

  // Title
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(20)
  doc.setTextColor(20, 20, 20)
  for (const line of doc.splitTextToSize(sheet.title || 'Brag sheet', contentW)) {
    room(24)
    doc.text(line, margin, y)
    y += 24
  }

  // Meta line: student · for · target · date
  const meta: string[] = []
  if (studentName.trim()) meta.push(studentName.trim())
  if (sheet.recommender.trim()) meta.push(`For ${sheet.recommender.trim()}`)
  if (sheet.target.trim()) meta.push(sheet.target.trim())
  const date = sheet.submitted_at ? new Date(sheet.submitted_at) : new Date()
  meta.push(
    date.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }),
  )
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(10.5)
  doc.setTextColor(120, 120, 120)
  for (const line of doc.splitTextToSize(meta.join('   ·   '), contentW)) {
    room(16)
    doc.text(line, margin, y)
    y += 15
  }
  y += 12

  // Questions & answers
  for (const f of sheet.fields) {
    const raw = (sheet.answers?.[f.id] ?? '').trim()

    doc.setFont('helvetica', 'bold')
    doc.setFontSize(11.5)
    doc.setTextColor(20, 20, 20)
    const qLines = doc.splitTextToSize(f.label, contentW)
    room(qLines.length * 15 + 6)
    for (const line of qLines) {
      doc.text(line, margin, y)
      y += 15
    }
    y += 3

    doc.setFont('helvetica', 'normal')
    doc.setFontSize(11)
    doc.setTextColor(55, 55, 55)
    if (!raw) {
      room(15)
      doc.setTextColor(160, 160, 160)
      doc.text('—', margin, y)
      y += 15
    } else if (f.type === 'list') {
      for (const item of raw.split('\n').map((s) => s.trim()).filter(Boolean)) {
        for (const [i, line] of doc.splitTextToSize(item, contentW - 14).entries()) {
          room(15)
          doc.text(i === 0 ? `•  ${line}` : `   ${line}`, margin, y)
          y += 15
        }
      }
    } else {
      for (const para of raw.split('\n')) {
        if (!para.trim()) {
          y += 8
          continue
        }
        for (const line of doc.splitTextToSize(para, contentW)) {
          room(15)
          doc.text(line, margin, y)
          y += 15
        }
      }
    }
    y += 16
  }

  return doc.output('blob')
}
