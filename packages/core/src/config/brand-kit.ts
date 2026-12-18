import { z } from 'zod';
import { loadJsonConfig } from './load';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'a #rrggbb colour');

export const brandKitSchema = z.object({
  channelName: z.string().min(1),
  colours: z.object({
    primary: hex,
    secondary: hex,
    accent: hex,
    background: hex,
    text: hex,
    positive: hex,
    negative: hex,
  }),
  fonts: z.object({
    heading: z.string().min(1),
    body: z.string().min(1),
    numbers: z.string().min(1),
  }),
  /** TTS voice id (milestone 2). Null until a voice is chosen. */
  narratorVoiceId: z.string().min(1).nullable(),
  chartStyle: z.object({
    palette: z.array(hex).min(3),
    gridlines: z.boolean(),
    animateInMs: z.number().int().nonnegative(),
    numberFormat: z.enum(['short', 'full']),
  }),
  imageStyle: z.object({
    description: z.string().min(1),
    /** AI images are off by default (build plan G1). */
    aiImagesEnabled: z.boolean(),
  }),
  /** Storage key or repo-relative path of the logo. Null until supplied. */
  logo: z.string().min(1).nullable(),
  lowerThird: z.object({
    background: hex,
    text: hex,
    font: z.string().min(1),
  }),
});

export type BrandKit = z.infer<typeof brandKitSchema>;

export function loadBrandKit(relativePath = 'brand/brand-kit.json'): BrandKit {
  return loadJsonConfig(relativePath, brandKitSchema);
}
