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

function validateReview(send, item, review) {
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
      if (payload.original_text !== item.original_text || payload.source !== item.source_platform) {
        send(409, { error: 'This submission has changed. Reopen the feedback to review it.' });
        return;
      }
      send(200, { grouping: payload.grouping, revision: payload.revision });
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
    collectJson(req, res, review => validateReview(send, item, review));
  } else {
    send(405, { error: 'Method not allowed.' });
  }
  return true;
}
