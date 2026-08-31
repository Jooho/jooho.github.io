import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const blog = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/blog' }),
  schema: z.object({
    title: z.string(),
    description: z.string().optional(),
    pubDate: z.coerce.date(),
    tags: z.array(z.string()).default([]),
    series: z.string().optional(),
    seriesOrder: z.number().optional(),
    platform: z.string().default('This site'),
    draft: z.boolean().default(false),
    // i18n: English is the default; a Korean version shares the same translationKey.
    lang: z.enum(['en', 'ko']).default('en'),
    translationKey: z.string().optional(),
  }),
});

export const collections = { blog };
