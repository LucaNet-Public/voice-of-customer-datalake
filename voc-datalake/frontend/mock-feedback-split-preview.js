// Seed the local feedback corpus with one record per submission. Only the CLI reads the fixtures.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { scopeAdmits } from './mock-scope.js';

const SAMPLES = ['pendo-multi', 'inbox-multi', 'pendo-single', 'inbox-ambiguous'];
const SCRIPT = fileURLToPath(new URL('../scripts/feedback-split-preview.py', import.meta.url));
const PYTHON = process.env.VOC_SPLIT_PREVIEW_PYTHON ?? fileURLToPath(new URL('../.venv/bin/python', import.meta.url));
const MAX_REVIEW_BYTES = 48_000;
const OPTIONS = { timeout: 8_000, maxBuffer: 128_000 };
const execute = promisify(execFile);

export async function splitPreviewFeedback() {
  // Frontend-only checkouts can still start the regular dev mock without Python.
  if (!process.env.VOC_SPLIT_PREVIEW_PYTHON && !existsSync(PYTHON)) return [];
  const now = new Date().toISOString();
  return Promise.all(SAMPLES.map(async sample => {
    const { stdout } = await execute(PYTHON, [SCRIPT, sample], OPTIONS);
    const proposal = JSON.parse(stdout);
    const { source, original_text, grouping, revision } = proposal;
    return {
      feedback_id: sample,
      source_id: sample,
      source_platform: source,
      source_channel: sample.startsWith('inbox-') ? 'email' : 'survey',
      source_created_at: now,
      processed_at: now,
      original_language: 'en',
      original_text,
      category: 'app',
      dimensions: { feedback_type: sample === 'inbox-ambiguous' ? 'performance' : 'bug' },
      dimension_sources: { feedback_type: 'source' },
      journey_stage: 'usage',
      impact_area: 'product',
      urgency: 'medium',
      sentiment_label: 'negative',
      sentiment_score: -0.5,
      ...(proposal.reason === 'split_proposed' && { split_preview: { revision, grouping } }),
    };
  }));
}

// Only the two synthetic examples have labelled request passages. Use the reviewed
// evidence, not the position or editable title, when assigning the fixture labels.
function feedbackItems(item, { titles, passages }) {
  const { split_preview, ...submission } = item;
  if (titles.length === 1) return [submission];
  return titles.map((title, index) => {
    const excerpts = [];
    for (const [position, passage] of passages.entries()) {
      if (passage.topic !== index + 1) continue;
      if (passages[position - 1]?.topic === passage.topic) excerpts[excerpts.length - 1] += passage.quote;
      else excerpts.push(passage.quote);
    }
    const text = excerpts.map(excerpt => excerpt.trim()).join('\n\n');
    const request = /Please add SSO|need a way to export comments/u.test(text);
    return {
      feedback_id: item.feedback_id + '-' + (index + 1),
      split_parent_id: item.feedback_id,
      source_id: item.source_id,
      source_platform: item.source_platform,
      source_channel: item.source_channel,
      source_created_at: item.source_created_at,
      processed_at: item.processed_at,
      original_language: item.original_language,
      original_text: text,
      title,
      category: item.category,
      journey_stage: item.journey_stage,
      impact_area: item.impact_area,
      urgency: item.urgency,
      dimensions: { feedback_type: request ? 'feature_request' : 'bug', triage: 'new' },
      dimension_sources: { feedback_type: 'source', triage: 'profile' },
      sentiment_label: request ? 'neutral' : 'negative',
      sentiment_score: request ? 0 : -0.5,
    };
  });
}

// Keep originals out of search, lists and metrics. Only expose the full text
// when every resulting item still exists and is visible to the caller.
export function originalSubmission(id, originals, feedback) {
  const original = originals.find(record => record.feedback_id === id);
  if (!original?.split_items || !scopeAdmits(original.category)) return undefined;
  return original.split_items.every(link => feedback.some(record =>
    record.feedback_id === link.feedback_id && scopeAdmits(record.category))) ? original : undefined;
}

function validateReview(send, item, review, feedback) {
  const input = JSON.stringify(review);
  if (Buffer.byteLength(input) > MAX_REVIEW_BYTES) {
    send(413, { error: 'The review exceeds the preview size limit.' });
    return;
  }
  const args = [SCRIPT, item.feedback_id, '--review', '-'];
  const child = execFile(PYTHON, args, OPTIONS, (error, stdout, stderr) => {
    if (error?.code === 2) {
      send(400, { error: stderr.match(/: error: ([^\r\n]+)/)?.[1] ?? 'The grouping could not be validated.' });
    } else if (error) {
      send(503, { error: 'The local preview needs the VoC Python development environment.' });
    } else {
      let payload;
      try {
        payload = JSON.parse(stdout);
      } catch {
        send(502, { error: 'The local preview returned an invalid response.' });
        return;
      }
      const position = feedback.indexOf(item);
      if (position < 0 || !scopeAdmits(item.category) || payload.original_text !== item.original_text
        || payload.source !== item.source_platform || payload.revision !== item.split_preview.revision) {
        send(409, { error: 'This submission has changed. Reopen the feedback to review it.' });
        return;
      }
      const items = feedbackItems(item, payload.grouping);
      if (items.length > 1) {
        item.split_items = items.map(({ feedback_id, title }) => ({ feedback_id, title }));
        delete item.split_preview;
      }
      feedback.splice(position, 1, ...items);
      send(200, { items: items.map(record => record.feedback_id) });
    }
  });
  child.stdin.on('error', () => { /* An early exit is reported by execFile. */ });
  child.stdin.end(input);
}

export function handleFeedbackSplitPreview(req, res, url, send, { collectJson, mockFeedback }) {
  if (url.pathname !== '/dev/feedback-split-preview') return false;
  const sample = url.searchParams.get('sample');
  const item = mockFeedback.find(record => record.feedback_id === sample);
  if (!SAMPLES.includes(sample) || !item?.split_preview || !scopeAdmits(item.category)) {
    send(404, { error: 'Unknown synthetic submission.' });
  } else if (req.method === 'POST') {
    collectJson(req, res, review => validateReview(send, item, review, mockFeedback));
  } else {
    send(405, { error: 'Method not allowed.' });
  }
  return true;
}
