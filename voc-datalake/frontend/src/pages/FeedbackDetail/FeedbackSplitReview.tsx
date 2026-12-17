import { useState, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Check, Pencil, RotateCcw } from 'lucide-react'
import { apiErrorFor } from '../../api/client'
import type { SplitPreview } from '../../api/feedbackSchema'

type Grouping = SplitPreview['grouping']

/** Reassign evidence in source order. Remove empty topics and renumber the remaining ones. */
function movePassage(grouping: Grouping, position: number, destination: string): Grouping {
  const topic = destination === 'new' ? grouping.titles.length + 1 : Number(destination)
  const titles = [...grouping.titles]
  if (destination === 'new') {
    const passage = grouping.passages[position]
    if (!passage) return grouping
    titles.push(Array.from(passage.quote.trim().replace(/\s+/gu, ' ')).slice(0, 80).join(''))
  }
  const passages = grouping.passages.map((passage, index) => index === position ? { ...passage, topic } : passage)
  const active = titles.map((_title, index) => index + 1).filter(number => passages.some(p => p.topic === number))
  return {
    titles: titles.filter((_title, index) => active.includes(index + 1)),
    passages: passages.map(passage => ({ ...passage, topic: active.indexOf(passage.topic) + 1 })),
  }
}

async function validateReview(sample: string, revision: string, grouping: Grouping) {
  // The dev proxy always targets the local mock, even when VoC has a configured remote API.
  const response = await fetch(`/api/dev/feedback-split-preview?sample=${encodeURIComponent(sample)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sample, revision, grouping }),
  })
  if (!response.ok) throw await apiErrorFor(response)
}

interface ReviewProps {
  readonly id: string
  readonly preview: SplitPreview
  readonly children: ReactNode
}

export default function FeedbackSplitReview({ id, preview, children }: ReviewProps) {
  const [draft, setDraft] = useState(preview.grouping)
  const [editing, setEditing] = useState(false)
  const review = useMutation({
    mutationFn: (grouping: Grouping) => validateReview(id, preview.revision, grouping),
    onSuccess: (_result, grouping) => {
      setDraft(grouping)
      setEditing(false)
    },
  })

  function update(grouping: Grouping) {
    review.reset()
    setDraft(grouping)
  }

  function keepTogether() {
    review.mutate({
      titles: ['Whole submission'],
      passages: draft.passages.map(passage => ({ ...passage, topic: 1 })),
    })
  }

  const count = draft.titles.length
  const status = review.isSuccess ? 'reviewed' : 'proposed'
  return (
    <section className="mb-6 space-y-3" aria-label="Feedback split review">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-text-strong" aria-live="polite">
          {count === 1 ? 'One feedback item' : `${count} ${status} items from one submission`}
        </h2>
        <span className="text-xs text-muted">Synthetic preview · Changes last until you close this review</span>
      </div>
      <fieldset disabled={review.isPending} className="min-w-0 space-y-3">
        {draft.titles.map((title, index) => {
          const topic = index + 1
          const evidence = draft.passages.map((passage, position) => ({ ...passage, position }))
            .filter(passage => passage.topic === topic)
          return (
            <div key={topic} className="rounded-lg border border-border p-3 sm:p-4 space-y-2 bg-bg-accent">
              <div className="flex items-center gap-2">
                <span className="badge badge-accent shrink-0">Item {topic}</span>
                {editing ? (
                  <input
                    className="input min-w-0 flex-1"
                    aria-label={`Item ${topic} title`}
                    value={title}
                    maxLength={120}
                    onChange={event => update({
                      ...draft, titles: draft.titles.map((name, current) => current === index ? event.target.value : name),
                    })}
                  />
                ) : <h3 className="break-words min-w-0 font-semibold text-text-strong">{title}</h3>}
              </div>
              {evidence.map(({ quote, position }) => (
                <div key={position} className="space-y-2 border-l-2 border-border-strong pl-3">
                  <p className="text-sm leading-relaxed whitespace-pre-wrap text-text">{quote}</p>
                  {editing && (
                    <label className="flex flex-wrap items-center gap-2 text-xs text-muted">
                      Passage {position + 1} assigned to
                      <select
                        className="select w-auto"
                        value={topic}
                        onChange={event => update(movePassage(draft, position, event.target.value))}
                      >
                        {draft.titles.map((_name, number) => <option key={number} value={number + 1}>Item {number + 1}</option>)}
                        {count < 8 && evidence.length > 1 && <option value="new">New item</option>}
                      </select>
                    </label>
                  )}
                </div>
              ))}
            </div>
          )
        })}
        <div className="flex flex-wrap gap-2 items-center">
          {review.isSuccess ? (
            <span role="status" className="text-sm text-ok inline-flex items-center gap-1">
              <Check size={16} aria-hidden="true" /> {count === 1 ? 'Kept together in preview' : 'Split accepted in preview'}
            </span>
          ) : (
            <>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => review.mutate(draft)}>
                {review.isPending ? 'Checking…' : 'Accept grouping'}
              </button>
              {!editing && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(true)}>
                  <Pencil size={14} aria-hidden="true" /> Edit grouping
                </button>
              )}
              {count > 1 && <button type="button" className="btn btn-ghost btn-sm" onClick={keepTogether}>Keep as one item</button>}
            </>
          )}
          {(editing || review.isSuccess) && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
              update(preview.grouping)
              setEditing(false)
            }}>
              <RotateCcw size={14} aria-hidden="true" /> Restore proposal
            </button>
          )}
        </div>
        {review.isError && <p role="alert" className="text-sm text-danger">{review.error.message}</p>}
      </fieldset>
      <details>
        <summary className="cursor-pointer text-sm font-medium text-accent-text py-1">Original submission</summary>
        {children}
      </details>
    </section>
  )
}
