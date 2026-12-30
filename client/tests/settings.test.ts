import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, readSettings } from '../src/state/settings';

describe('saved settings', () => {
  it('fall back to the defaults when nothing or nonsense is stored', () => {
    expect(readSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(readSettings('not json')).toEqual(DEFAULT_SETTINGS);
    expect(readSettings('[1,2]')).toEqual(DEFAULT_SETTINGS);
  });

  it('keep valid values and replace invalid ones one by one', () => {
    const stored = JSON.stringify({
      maxRows: 500,
      queryTimeoutMs: 50,
      explainMode: 'actual',
      editorFontSize: 40,
      editorWordWrap: 'yes',
      benchmark: { measurement: 'application', warmupRuns: 25, measuredRuns: 10, timeoutMs: 5000 },
    });
    expect(readSettings(stored)).toEqual({
      maxRows: 500,
      queryTimeoutMs: DEFAULT_SETTINGS.queryTimeoutMs,
      explainMode: 'actual',
      editorFontSize: DEFAULT_SETTINGS.editorFontSize,
      editorWordWrap: false,
      benchmark: { measurement: 'application', warmupRuns: 3, measuredRuns: 10, timeoutMs: 5000 },
    });
  });
});
