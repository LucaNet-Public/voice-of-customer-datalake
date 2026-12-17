import { z } from 'zod'
import { apiErrorFor } from '../../api/client'

export const SAMPLE_LABELS = {
  'pendo-multi': 'Pendo · CSV export and SSO',
  'inbox-multi': 'Shared inbox · Dashboard and bulk export',
  'pendo-single': 'Pendo · Export timeout with reproduction steps',
  'inbox-ambiguous': 'Shared inbox · Ambiguous report slowdown',
} as const

export type SplitSample = keyof typeof SAMPLE_LABELS

export function isSplitSample(value: string): value is SplitSample {
  return Object.hasOwn(SAMPLE_LABELS, value)
}

const groupingSchema = z.object({
  titles: z.array(z.string()),
  passages: z.array(z.object({ topic: z.number().int().positive(), quote: z.string() })),
})

const previewSchema = z.object({
  sample: z.string(),
  source: z.string(),
  revision: z.string(),
  grouping: groupingSchema,
  locations: z.array(z.object({ start: z.number().int().nonnegative() })),
})

export type Grouping = z.infer<typeof groupingSchema>
export type SplitPreview = z.infer<typeof previewSchema>

export async function fetchSplitPreview(sample: SplitSample, body?: { revision: string; grouping: Grouping }) {
  // The proxy targets the local mock API. This pilot never uses a configured deployment endpoint.
  const response = await fetch(`/api/dev/feedback-split-preview?sample=${sample}`, body === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sample, ...body }),
  })
  if (!response.ok) throw await apiErrorFor(response)
  return previewSchema.parse(await response.json())
}
