"""Run and review a feedback split preview with built-in synthetic samples."""

import argparse
import hashlib
import json
import sys
from dataclasses import asdict
from pathlib import Path
from time import perf_counter

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'lambda'))

from shared.feedback_split_preview import (
    MAX_PASSAGES,
    MAX_PREVIEW_CHARS,
    PROMPT_VERSION,
    SYSTEM_PROMPT,
    Preview,
    model_prompt,
    preview_grouping,
    sentence_spans,
    validate_grouping,
)
from shared.ingest_schemas import IngestMessage

SAMPLES = {
    'pendo-multi': (
        'Pendo',
        (
            'CSV export fails above 10,000 rows. Exporting one month at a time works, but quarterly close now takes an hour.',
            'Please add SSO for contractors. Our IT team cannot provision a separate account for each contractor.',
            'For the export issue, the error shows up as soon as I click Download.',
        ),
        ('CSV export fails above 10,000 rows', 'SSO for contractors'),
        ((1, 5), (3,)),
    ),
    'pendo-single': (
        'Pendo',
        (
            'CSV export times out.',
            'Select the full quarter and click Download. A one-month range works as a workaround.',
        ),
        (),
        (),
    ),
    'inbox-multi': (
        'Shared feedback inbox',
        (
            'Hello, we have two requests from our last reporting cycle.',
            (
                'To reproduce the dashboard issue, open a saved view and switch from the current period to the prior quarter. '
                'The revenue chart switches periods, while the related variance chart keeps the current period. '
                'We can refresh manually to get the right numbers. This affects the same view in two browsers. '
                'Our controllers compare the charts during close and have to reopen the view before reviewing the differences.'
            ),
            (
                'We also need a way to export comments in bulk. Our audit team reviews explanations outside the application. '
                'Today each explanation has to be opened and copied individually, sometimes for more than a hundred entries.'
            ),
            'For the dashboard issue, the chart only updates after we refresh the whole page. Thanks.',
        ),
        ('Saved dashboard shows mismatched periods', 'Bulk export of comments'),
        ((2, 10), (7,)),
    ),
    'inbox-ambiguous': (
        'Shared feedback inbox',
        ('The report and the export both seem slow. This could be the same issue. I cannot tell which step is stalled.',),
        (),
        (),
    ),
}


def _sample(sample_id: str) -> tuple[IngestMessage, str]:
    source, passages, titles, assignments = SAMPLES[sample_id]
    record = IngestMessage.model_validate({
        'id': sample_id,
        'source_platform': source,
        'created_at': '2026-01-01T00:00:00Z',
        'text': '\n\n'.join(passages),
    })
    sample_proposal = json.dumps({'items': [
        {'title': title, 'starts': starts}
        for title, starts in zip(titles, assignments, strict=True)
    ]})
    return record, sample_proposal


def _model_response(text: str, model_id: str) -> tuple[str | None, dict]:
    import boto3
    from botocore.config import Config
    from botocore.exceptions import BotoCoreError, ClientError

    from shared.converse import build_blocks_request

    request = build_blocks_request(
        model_id, messages=[{'role': 'user', 'content': [{'text': model_prompt(text)}]}],
        system_prompt=SYSTEM_PROMPT, max_tokens=8_192,
    )
    started = perf_counter()
    try:
        client = boto3.client('bedrock-runtime', config=Config(
            connect_timeout=5, read_timeout=60, retries={'total_max_attempts': 1},
        ))
        response = client.converse(**request)
    except (BotoCoreError, ClientError) as error:
        return None, {'model_id': request['modelId'], 'error': type(error).__name__}
    metrics = {
        'model_id': request['modelId'],
        'elapsed_ms': round((perf_counter() - started) * 1_000),
        'usage': response.get('usage', {}),
        'stop_reason': response.get('stopReason'),
    }
    if metrics['stop_reason'] != 'end_turn':
        return None, metrics
    content = response['output']['message']['content']
    return ''.join(block.get('text', '') for block in content), metrics


def _load_review(path: Path, record: IngestMessage, revision: str) -> Preview:
    review = json.load(sys.stdin) if path == Path('-') else json.loads(path.read_text(encoding='utf-8'))
    if not isinstance(review, dict) or review.get('sample') != record.id or review.get('revision') != revision:
        raise ValueError('This review is for a different source record or revision. Generate a fresh preview.')
    return Preview(validate_grouping(record.text, review.get('grouping')), 'reviewed_locally')


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('sample', choices=SAMPLES, help='Built-in synthetic source record')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--model-id', help='Call Bedrock in the configured AWS profile and region')
    mode.add_argument('--review', type=Path, help='Validate an edited preview JSON file, or - for stdin')
    args = parser.parse_args()
    record, sample_proposal = _sample(args.sample)
    revision = hashlib.sha256(record.model_dump_json(exclude_none=True).encode()).hexdigest()
    metrics = {}
    if args.review:
        try:
            preview = _load_review(args.review, record, revision)
        except (OSError, ValueError) as error:
            parser.error(str(error))
        origin = 'reviewer'
    elif args.model_id:
        response = None
        if len(record.text) <= MAX_PREVIEW_CHARS and 2 <= len(sentence_spans(record.text)) <= MAX_PASSAGES:
            response, metrics = _model_response(record.text, args.model_id)
        preview = preview_grouping(record.text, response)
        origin = 'bedrock'
    else:
        preview = preview_grouping(record.text, sample_proposal)
        origin = 'fixture'
    print(json.dumps({
        'sample': record.id,
        'source': record.source_platform,
        'original_text': record.text,
        'revision': revision,
        'origin': origin,
        'reason': preview.reason,
        'prompt_version': PROMPT_VERSION,
        'grouping': preview.grouping.as_review(record.text),
        'locations': [asdict(passage) for passage in preview.grouping.passages],
        'metrics': metrics,
    }, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
