import { z } from 'zod';
import { BEAT_IDS } from '../config/m1';

export const CLAIM_TYPES = ['number', 'date', 'name', 'allegation', 'quote', 'general'] as const;
export type ClaimTypeName = (typeof CLAIM_TYPES)[number];

/**
 * The script body (BUILD_BRIEF.md), stored as ScriptVersion.body. Narration carries claim
 * markers like [[c:c3]]; every claim links to Excerpt ids, never to a URL alone. Additions:
 * `factual` and `hook` per paragraph (for lint) and `pronunciations` (for narration, M2).
 */
export const paragraphSchema = z.object({
  id: z.string().regex(/^p\d+$/),
  text: z.string().min(1),
  visualIntent: z.string().min(1),
  estSeconds: z.number().int().min(0),
  factual: z.boolean(),
  hook: z.boolean(),
});

export const beatSchema = z.object({
  id: z.enum(BEAT_IDS),
  chapterTitle: z.string().min(1),
  paragraphs: z.array(paragraphSchema).min(1),
});

export const claimSchema = z.object({
  id: z.string().regex(/^c\d+$/),
  text: z.string().min(1),
  type: z.enum(CLAIM_TYPES),
  excerptIds: z.array(z.string()).min(1),
});

export const scriptBodySchema = z.object({
  workingTitle: z.string().min(1),
  beats: z.array(beatSchema).length(6),
  claims: z.array(claimSchema),
  pronunciations: z.array(z.object({ term: z.string(), phonetic: z.string() })).default([]),
});
export type ScriptBody = z.infer<typeof scriptBodySchema>;
export type ScriptParagraph = z.infer<typeof paragraphSchema>;
export type ScriptClaim = z.infer<typeof claimSchema>;

/**
 * What the model returns: the same shape without length or format constraints (structured
 * output can't enforce those), and excerpt aliases ("e12") instead of database ids.
 */
export const scriptWireSchema = z.object({
  workingTitle: z.string(),
  beats: z.array(
    z.object({
      id: z.enum(BEAT_IDS),
      chapterTitle: z.string(),
      paragraphs: z.array(
        z.object({
          id: z.string(),
          text: z.string(),
          visualIntent: z.string(),
          estSeconds: z.number(),
          factual: z.boolean(),
          hook: z.boolean(),
        }),
      ),
    }),
  ),
  claims: z.array(
    z.object({
      id: z.string(),
      text: z.string(),
      type: z.enum(CLAIM_TYPES),
      excerptIds: z.array(z.string()),
    }),
  ),
  pronunciations: z.array(z.object({ term: z.string(), phonetic: z.string() })),
});
export type ScriptWire = z.infer<typeof scriptWireSchema>;
