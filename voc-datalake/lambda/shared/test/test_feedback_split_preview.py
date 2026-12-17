"""A proposed split must keep every part of the source traceable."""

import json

import pytest

from shared.feedback_split_preview import MAX_PREVIEW_CHARS, preview_grouping, validate_grouping


def test_non_adjacent_and_repeated_unicode_passages_resolve_in_source_order():
    export = "Échec à l'export 😕."
    text = f'{export} Ajouter le SSO. {export}'
    proposal = {
        'titles': ['Export', 'SSO'],
        'passages': [
            {'topic': 1, 'quote': export},
            {'topic': 2, 'quote': 'Ajouter le SSO.'},
            {'topic': 1, 'quote': export},
        ],
    }

    preview = preview_grouping(text, json.dumps(proposal))

    assert preview.reason == 'split_proposed'
    assert preview.grouping.as_review(text) == proposal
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
def test_invalid_or_incomplete_proposal_keeps_entire_source(passages, titles):
    text = 'CSV fails. Retry works. Add SSO.'
    proposal = {'titles': titles, 'passages': [{'topic': topic, 'quote': quote} for topic, quote in passages]}

    preview = preview_grouping(text, json.dumps(proposal))

    assert preview.reason == 'invalid_proposal'
    assert preview.grouping.as_review(text)['passages'] == [{'topic': 1, 'quote': text}]


@pytest.mark.parametrize(('answer', 'reason'), [
    (None, 'model_unavailable'),
    ('{"titles": [', 'invalid_proposal'),
    ('{"titles": [], "passages": []}', 'single_topic_or_ambiguous'),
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
