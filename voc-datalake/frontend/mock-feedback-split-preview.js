// Local Categories pilot. The browser and the CLI use the same synthetic samples and Python validator.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SAMPLES = new Set(['pendo-multi', 'pendo-single', 'inbox-multi', 'inbox-ambiguous']);
const SCRIPT = fileURLToPath(new URL('../scripts/feedback-split-preview.py', import.meta.url));
const PYTHON = process.env.VOC_SPLIT_PREVIEW_PYTHON ?? fileURLToPath(new URL('../.venv/bin/python', import.meta.url));
const MAX_REVIEW_BYTES = 48_000;

function runPreview(send, sample, review) {
  const input = review === undefined ? undefined : JSON.stringify(review);
  if (input !== undefined && Buffer.byteLength(input) > MAX_REVIEW_BYTES) {
    send(413, { error: 'The review exceeds the preview size limit.' });
    return;
  }
  const args = [SCRIPT, sample];
  if (input !== undefined) args.push('--review', '-');
  const child = execFile(PYTHON, args, { timeout: 8_000, maxBuffer: 128_000 }, (error, stdout, stderr) => {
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
      send(200, payload);
    }
  });
  child.stdin.on('error', () => { /* An early exit is reported by execFile. */ });
  child.stdin.end(input);
}

export function handleFeedbackSplitPreview(req, res, url, send, { collectJson }) {
  if (url.pathname !== '/dev/feedback-split-preview') return false;
  const sample = url.searchParams.get('sample');
  if (!SAMPLES.has(sample)) {
    send(404, { error: 'Unknown synthetic submission.' });
  } else if (req.method === 'GET') {
    runPreview(send, sample);
  } else if (req.method === 'POST') {
    collectJson(req, res, review => runPreview(send, sample, review));
  } else {
    send(405, { error: 'Method not allowed.' });
  }
  return true;
}
