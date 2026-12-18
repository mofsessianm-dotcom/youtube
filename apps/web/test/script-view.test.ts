import { describe, expect, it } from 'vitest';
import { segmentParagraph, verdictTone } from '../lib/script-view';

describe('segmentParagraph', () => {
  it('highlights the sentence each marker closes', () => {
    expect(
      segmentParagraph('It was 1997. Revenue reached $9.9 billion [[c:c3]]. Nobody noticed.'),
    ).toEqual([
      { kind: 'text', text: 'It was 1997. ' },
      { kind: 'claimed', text: 'Revenue reached $9.9 billion ', claimId: 'c3' },
      { kind: 'marker', claimId: 'c3' },
      { kind: 'text', text: '. Nobody noticed.' },
    ]);
  });

  it('handles a marker after the full stop and markers in a row', () => {
    expect(segmentParagraph('First. Sales doubled. [[c:c1]] [[c:C2]]')).toEqual([
      { kind: 'text', text: 'First. ' },
      { kind: 'claimed', text: 'Sales doubled. ', claimId: 'c1' },
      { kind: 'marker', claimId: 'c1' },
      { kind: 'text', text: ' ' },
      { kind: 'marker', claimId: 'c2' },
    ]);
  });

  it('leaves text without markers alone', () => {
    expect(segmentParagraph('No facts here.')).toEqual([{ kind: 'text', text: 'No facts here.' }]);
  });
});

describe('verdictTone', () => {
  it('maps verdicts to badge tones, and a missing claim to bad', () => {
    expect(verdictTone('supported')).toBe('ok');
    expect(verdictTone('partial')).toBe('warn');
    expect(verdictTone('contradicted')).toBe('bad');
    expect(verdictTone('insufficient')).toBe('bad');
    expect(verdictTone(undefined)).toBe('bad');
    expect(verdictTone('unverified')).toBe('idle');
  });
});
