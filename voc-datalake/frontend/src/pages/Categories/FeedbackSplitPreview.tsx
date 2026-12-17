import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowLeft, ChevronRight, RotateCcw, Split } from 'lucide-react'
import LoadFailed from '../../components/LoadFailed/LoadFailed'
import { PageTitle } from '../../components/PageTitle/PageTitle'
import { CenteredSpinner } from './ExportPageHeader'
import { fetchSplitPreview, isSplitSample, SAMPLE_LABELS } from './feedbackSplitPreviewApi'
import type { Grouping, SplitPreview, SplitSample } from './feedbackSplitPreviewApi'

const MAX_TOPICS = 8

function movePassage(grouping: Grouping, passageIndex: number, direction: string): Grouping {
  const topic = direction === 'new' ? grouping.titles.length + 1 : Number(direction)
  const titles = direction === 'new' ? [...grouping.titles, `New item ${topic}`] : grouping.titles
  const passages = grouping.passages.map((passage, index) => index === passageIndex ? { ...passage, topic } : passage)
  const active = titles.map((_title, index) => index + 1).filter(number => passages.some(passage => passage.topic === number))
  return {
    titles: titles.filter((_title, index) => active.includes(index + 1)),
    passages: passages.map(passage => ({ ...passage, topic: active.indexOf(passage.topic) + 1 })),
  }
}

function GroupingEditor({ preview, sample }: Readonly<{ preview: SplitPreview; sample: SplitSample }>) {
  const [draft, setDraft] = useState(preview.grouping)
  const [highlighted, setHighlighted] = useState<number | null>(null)
  const validation = useMutation({
    mutationFn: (grouping: Grouping) => fetchSplitPreview(sample, { revision: preview.revision, grouping }),
  })

  function updateDraft(grouping: Grouping) {
    setDraft(grouping)
    validation.reset()
  }

  function keepWhole() {
    updateDraft({
      titles: ['Whole submission'],
      passages: draft.passages.map(passage => ({ ...passage, topic: 1 })),
    })
    setHighlighted(null)
  }

  const count = draft.titles.length
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
        <span className="font-medium text-text">{preview.source}</span>
        <span className="flex items-center gap-2">1 source submission <ChevronRight size={14} aria-hidden="true" /> {count} {count === 1 ? 'feedback item' : 'feedback items'}</span>
      </div>

      <fieldset disabled={validation.isPending} className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <section className="card min-w-0 space-y-3" aria-labelledby="split-preview-source">
          <h2 id="split-preview-source" className="font-semibold text-text-strong">Source submission</h2>
          <ol className="space-y-3">
            {draft.passages.map(({ quote, topic }, index) => {
              const start = preview.locations[index]?.start ?? index
              return (
                <li key={start} className={`space-y-2 rounded-lg border p-3 ${highlighted === topic ? 'border-accent bg-accent-subtle' : 'border-border'}`}>
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-text">{quote}</p>
                  <label className="flex flex-wrap items-center gap-2 text-xs text-muted">
                    <span>Passage {index + 1} assigned to</span>
                    <select
                      className="select w-auto max-w-full"
                      value={topic}
                      onChange={event => {
                        updateDraft(movePassage(draft, index, event.target.value))
                        setHighlighted(null)
                      }}
                    >
                      {draft.titles.map((_title, number) => <option key={number} value={number + 1}>Item {number + 1}</option>)}
                      {count < MAX_TOPICS && draft.passages.filter(passage => passage.topic === topic).length > 1 && (
                        <option value="new">New item</option>
                      )}
                    </select>
                  </label>
                </li>
              )
            })}
          </ol>
        </section>

        <section className="card min-w-0 space-y-3" aria-labelledby="split-preview-items">
          <h2 id="split-preview-items" className="font-semibold text-text-strong">Proposed feedback items</h2>
          <ol className="space-y-3">
            {draft.titles.map((title, index) => {
              const topic = index + 1
              const passageCount = draft.passages.filter(passage => passage.topic === topic).length
              return (
                <li key={topic} className="space-y-2 rounded-lg border border-border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-medium text-text" htmlFor={`split-preview-title-${topic}`}>Item {topic} title</label>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      aria-pressed={highlighted === topic}
                      aria-label={`Highlight source passages for item ${topic}`}
                      onClick={() => setHighlighted(highlighted === topic ? null : topic)}
                    >
                      {passageCount} {passageCount === 1 ? 'passage' : 'passages'}
                    </button>
                  </div>
                  <input
                    id={`split-preview-title-${topic}`}
                    className="input w-full"
                    value={title}
                    maxLength={120}
                    onChange={event => updateDraft({
                      ...draft,
                      titles: draft.titles.map((name, current) => current === index ? event.target.value : name),
                    })}
                  />
                </li>
              )
            })}
          </ol>
          <div className="flex flex-wrap gap-2 pt-2">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => validation.mutate(draft)}>
              {validation.isPending ? 'Validating…' : 'Validate grouping'}
            </button>
            {count > 1 && <button type="button" className="btn btn-secondary btn-sm" onClick={keepWhole}>Keep as one item</button>}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
              updateDraft(preview.grouping)
              setHighlighted(null)
            }}>
              <RotateCcw size={14} aria-hidden="true" /> Restore proposal
            </button>
          </div>
          {validation.isError && <p role="alert" className="text-sm text-danger">{validation.error.message}</p>}
          {validation.isSuccess && <p role="status" className="text-sm text-text">Grouping validated. Every source passage is accounted for.</p>}
        </section>
      </fieldset>
    </div>
  )
}

export default function FeedbackSplitPreview() {
  const [sample, setSample] = useState<SplitSample>('pendo-multi')
  const preview = useQuery({
    queryKey: ['feedback-split-preview', sample],
    queryFn: () => fetchSplitPreview(sample),
    retry: false,
  })

  return (
    <div className="space-y-5">
      <Link to="/categories" className="btn btn-ghost btn-sm"><ArrowLeft size={16} aria-hidden="true" /> Categories</Link>
      <div className="flex flex-wrap items-center gap-3">
        <span className="rounded-lg bg-accent-subtle p-2.5 text-accent"><Split size={21} aria-hidden="true" /></span>
        <PageTitle title="Feedback split preview" subtitle="Review and regroup proposed items from synthetic Pendo and inbox submissions." />
      </div>
      <label className="block max-w-sm text-sm font-medium text-text">
        Sample submission
        <select className="select mt-1.5 w-full" value={sample} onChange={event => {
          if (isSplitSample(event.target.value)) setSample(event.target.value)
        }}>
          {Object.entries(SAMPLE_LABELS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      {preview.isPending && <CenteredSpinner />}
      {preview.isError && <LoadFailed onRetry={() => { void preview.refetch() }} retrying={preview.isFetching} />}
      {preview.data && <GroupingEditor key={preview.data.revision} preview={preview.data} sample={sample} />}
    </div>
  )
}
