import { strict as assert } from 'node:assert'
import { existsSync } from 'node:fs'
import { describe, it } from 'node:test'
import { mockCaller, useMockServer } from './mock-server-harness.mjs'

const available = process.env.VOC_SPLIT_PREVIEW_PYTHON || existsSync(new URL('../../.venv/bin/python', import.meta.url))

describe('dev mock: feedback split review', { skip: !available }, () => {
  const call = mockCaller(useMockServer())
  const read = async path => {
    const [status, body] = await call('GET', path)
    assert.equal(status, 200)
    return body
  }
  const review = body => call('POST', '/dev/feedback-split-preview?sample=' + body.sample, body)

  it('replaces one submission once, preserves evidence and allows independent triage', async () => {
    const sample = 'pendo-multi'
    const original = await read('/feedback/' + sample)
    const decision = { sample, ...original.split_preview }
    assert.deepEqual(decision.grouping.passages.map(p => p.topic), [1, 1, 2, 2, 1])
    assert.equal(decision.grouping.passages.map(p => p.quote).join(''), original.original_text)
    decision.grouping.titles[0] = 'CSV limit'
    assert.equal((await review({ ...decision, revision: 'stale' }))[0], 400)
    assert.equal((await read('/feedback?source=Pendo')).total, 2)
    const attempts = await Promise.all([review(decision), review(decision)])
    assert.equal(attempts.filter(([status]) => status === 200).length, 1)
    const { items, total } = await read('/feedback?source=Pendo')
    assert.equal(total, 3)
    assert.equal((await read('/metrics/summary?source=Pendo')).total_feedback, 3)
    const [bug, request] = items.filter(item => item.split_parent_id === sample)
    const passages = original.original_text.split('\n\n')
    assert.equal(bug.original_text, [passages[0], passages[2]].join('\n\n'))
    assert.equal(request.original_text, passages[1])
    assert.equal(bug.title, 'CSV limit')
    assert.equal(request.dimensions.feedback_type, 'feature_request')
    assert.equal((await read('/feedback/search?q=SSO&source=Pendo')).items[0].feedback_id, request.feedback_id)
    const parent = await read('/feedback/' + sample)
    assert.equal(parent.original_text, original.original_text)
    assert.deepEqual(parent.split_items.map(item => item.feedback_id), [bug.feedback_id, request.feedback_id])
    const [status] = await call('PUT', '/feedback/' + bug.feedback_id + '/dimensions', { dimensions: { triage: 'resolved' } })
    assert.equal(status, 200)
    assert.equal((await read('/feedback/' + bug.feedback_id)).dimensions.triage, 'resolved')
    assert.equal((await read('/feedback/' + request.feedback_id)).dimensions.triage, 'new')
  })

  it('keeps the original intact when the reviewer declines the split', async () => {
    const sample = 'inbox-multi'
    const original = await read('/feedback/' + sample)
    const { revision, grouping } = original.split_preview
    assert.deepEqual(grouping.passages.map(p => p.topic), [1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1])
    const passages = grouping.passages.map(p => ({ ...p, topic: 1 }))
    const [status] = await review({ sample, revision, grouping: { titles: ['Whole submission'], passages } })
    assert.equal(status, 200)
    const kept = await read('/feedback/' + sample)
    assert.equal(kept.original_text, original.original_text)
    assert.equal(kept.split_preview, undefined)
    assert.equal(kept.split_items, undefined)
  })
})
