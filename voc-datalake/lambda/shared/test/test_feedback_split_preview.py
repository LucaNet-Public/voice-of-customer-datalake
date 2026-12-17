"""A proposed split must keep every part of the source traceable."""

import json

import pytest

from shared.feedback_split_preview import (
    MAX_PASSAGES,
    MAX_PREVIEW_CHARS,
    model_prompt,
    preview_grouping,
    sentence_spans,
    validate_grouping,
)


def test_non_adjacent_and_repeated_unicode_passages_resolve_in_source_order():
    export = "Échec à l'export 😕."
    text = f'{export} Ajouter le SSO. {export}'
    proposal = {'items': [{'title': 'Export', 'starts': [1, 3]}, {'title': 'SSO', 'starts': [2]}]}

    preview = preview_grouping(text, json.dumps(proposal))

    assert preview.reason == 'split_proposed'
    assert [p.topic for p in preview.grouping.passages] == [1, 2, 1]
    assert validate_grouping(text, preview.grouping.as_review(text)) == preview.grouping
    assert preview.grouping.passages[-1].start == text.rindex('Échec')


@pytest.mark.parametrize(('passages', 'titles'), [
    ([(1, 'CSV fails'), (2, 'Add SSO.')], ['Export', 'SSO']),  # Skips the workaround.
    ([(1, 'CSV fails. Retry works.')], ['Export']),  # Drops the final request.
    ([(1, 'CSV fails. Retry works.'), (2, 'SSO fails.')], ['Export', 'SSO']),  # Invents a quote.
    ([(2, 'Add SSO.'), (1, 'CSV fails. Retry works.')], ['Export', 'SSO']),  # Reorders quotes.
    ([(1, 'CSV fails. Retry works.'), (1, 'Add SSO.')], ['Export', 'SSO']),  # Leaves an unused title.
    ([(True, 'CSV fails. Retry works.'), (2, 'Add SSO.')], ['Export', 'SSO']),
    ([(1, 'CSV fails. Retry works.'), (2, 'Add SSO.')], ['Export', 'export']),
])
def test_invalid_or_incomplete_review_is_rejected(passages, titles):
    text = 'CSV fails. Retry works. Add SSO.'
    proposal = {'titles': titles, 'passages': [{'topic': topic, 'quote': quote} for topic, quote in passages]}

    with pytest.raises(ValueError, match=r'.+'):
        validate_grouping(text, proposal)


@pytest.mark.parametrize('bad_starts', [[], [True], [0], [1], [2, 2], [4], [-1], ['2'], [1.5], None])
def test_unknown_or_conflicting_starts_keep_the_original(bad_starts):
    text = 'CSV fails. Add SSO. Retry works.'
    proposal = {'items': [{'title': 'Export', 'starts': [1, 3]}, {'title': 'SSO', 'starts': bad_starts}]}
    preview = preview_grouping(text, json.dumps(proposal))

    assert preview.reason == 'invalid_proposal'
    assert preview.grouping.as_review(text)['passages'] == [{'topic': 1, 'quote': text}]


@pytest.mark.parametrize(('answer', 'reason'), [
    (None, 'model_unavailable'),
    ('{"titles": [', 'invalid_proposal'),
    ('{"items": []}', 'single_topic_or_ambiguous'),
    ('{"items": [{"title":"Export","starts":[1]}]}', 'single_topic_or_ambiguous'),
    ('{"items": [{"title":"Export","starts":[1],"quote":"invented"}]}', 'invalid_proposal'),
    ('{"items": [{"title":"Export","starts":[1]}, {"title":"export","starts":[2]}]}', 'invalid_proposal'),
])
def test_unusable_or_single_topic_responses_keep_the_record_whole(answer, reason):
    text = 'CSV export fails. Exporting one month at a time works.'

    preview = preview_grouping(text, answer)

    assert preview.reason == reason
    assert preview.grouping.as_review(text)['passages'] == [{'topic': 1, 'quote': text}]


def test_oversized_input_keeps_the_complete_record():
    text = 'a' * (MAX_PREVIEW_CHARS + 1)

    preview = preview_grouping(text, None)

    assert preview.reason == 'text_too_long'
    assert preview.grouping.passages[0].end == len(text)


def test_sentence_limit_does_not_truncate_feedback():
    text = 'An issue. ' * (MAX_PASSAGES + 1)
    preview = preview_grouping(text, None)
    assert preview.reason == 'too_many_sentences'
    assert preview.grouping.passages[0].end == len(text)


def test_split_within_a_paragraph_and_resume_after_another_topic():
    text = 'Hello,\n\n* Export fails. Retry works. Add SSO.\r\n\r\nThe export crashed again! Thanks.\n'
    assert [json.loads(p) for p in model_prompt(text).split('\n\n')] == [
        '[1] Hello,', '[2] * Export fails. [3] Retry works. [4] Add SSO.',
        '[5] The export crashed again! [6] Thanks.',
    ]
    proposal = {'items': [{'title': 'Export', 'starts': [2, 5]}, {'title': 'SSO', 'starts': [4]}]}
    preview = preview_grouping(text, json.dumps(proposal))
    assert [p.topic for p in preview.grouping.passages] == [1, 1, 1, 2, 1, 1]
    review = preview.grouping.as_review(text)
    assert ''.join(p['quote'] for p in review['passages']) == text
    assert validate_grouping(text, review) == preview.grouping


@pytest.mark.parametrize('parts', [
    ['Dr. Meier testet z. B. Version 3.2. ', 'Es fehlt ca. die Hälfte.'],
    ['1. Filter fehlen\n', '2. Text ist\nzu lang\n', '* Export fehlt'],
    ['Sie sagt „Fehler!“ ', 'Das Fenster schließt sich.'],
    ['Beispiel:\n\n![](cid:screenshot.png)\n\n', 'Anderes Problem.'],
    ['导出失败。', '请添加登录。'],
])
def test_sentence_offsets_preserve_formatting(parts):
    text = ''.join(parts)
    assert [text[a:b] for a, b in sentence_spans(text)] == parts


def test_reviewer_can_regroup_inline_requests_or_keep_the_submission_whole():
    text = 'Fix the export, and please add SSO.'
    review = {
        'titles': ['Fix export', 'Add SSO'],
        'passages': [{'topic': 1, 'quote': 'Fix the export,'}, {'topic': 2, 'quote': 'and please add SSO.'}],
    }

    assert validate_grouping(text, review).as_review(text) == review
    assert validate_grouping(text, {'titles': [], 'passages': []}).as_review(text)['passages'] == [
        {'topic': 1, 'quote': text},
    ]
