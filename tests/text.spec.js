const { test, expect } = require('@playwright/test');
const {
  speechSuffix, findMatches, shiftSegments, segmentsToSrt, textWithTimestamps, notesToMarkdown, markdownToNotes,
  summarizeNote,
} = require('../text.js');

const formatted = { voiceCommands: true };

test('converts spoken punctuation and capitalizes sentences', () => {
  expect(speechSuffix('', 'hello comma world period how are you question mark new paragraph next', formatted))
    .toBe('Hello, world. How are you?\n\nNext');
  expect(speechSuffix('', 'note colon buy milk semicolon eggs exclamation point new line done', formatted))
    .toBe('Note: buy milk; eggs!\nDone');
});

test('leaves words that only contain a command and decimal numbers alone', () => {
  expect(speechSuffix('', 'the periodic table has a colonel', formatted)).toBe('The periodic table has a colonel');
  expect(speechSuffix('', 'pi is 3.14 period', formatted)).toBe('Pi is 3.14.');
});

test('continues sentences across separate results', () => {
  expect(speechSuffix('Hello.', 'world', formatted)).toBe(' World');
  expect(speechSuffix('Hello', 'world', formatted)).toBe(' world');
  expect(speechSuffix('Hello', 'comma world', formatted)).toBe(', world');
  expect(speechSuffix('Hello\n', 'world', formatted)).toBe('World');
});

test('keeps speech as spoken without voice commands', () => {
  expect(speechSuffix('', ' hello comma world ', {})).toBe('hello comma world');
  expect(speechSuffix('hello', 'world period', {})).toBe(' world period');
});

test('finds literal text regardless of case and line breaks', () => {
  expect(findMatches('a.b A.B axb', 'a.b')).toEqual([{ start: 0, end: 3 }, { start: 4, end: 7 }]);
  expect(findMatches('buy\n milk', 'Buy milk')).toEqual([{ start: 0, end: 9 }]);
  expect(findMatches('anything', '  ')).toEqual([]);
});

test('moves segments with edits and drops deleted ones', () => {
  const segments = [{ start: 0, end: 4 }, { start: 5, end: 9 }];
  expect(shiftSegments(segments, 'One. Two.', 'Zero One. Two.').map((s) => 'Zero One. Two.'.slice(s.start, s.end)))
    .toEqual(['One.', 'Two.']);
  expect(shiftSegments(segments, 'One. Two.', 'One. Three.').map((s) => 'One. Three.'.slice(s.start, s.end)))
    .toEqual(['One.', 'Three.']);
  expect(shiftSegments(segments, 'One. Two.', ' Two.')).toHaveLength(1);
  expect(shiftSegments(segments, 'One. Two.', '')).toEqual([]);

  const text = 'hello wonderful people and bar';
  const spanning = shiftSegments([{ start: 0, end: 11 }, { start: 12, end: 19 }], 'hello world foo bar', text);
  expect(spanning.map((s) => text.slice(s.start, s.end))).toEqual(['hello wonderful people and', ' bar']);
});

test('writes valid SRT cues and optional timestamps', () => {
  const text = 'One\n\n--> two. Three.';
  const segments = [
    { start: 0, end: 13, time: 1000, endTime: 5000 },
    { start: 14, end: 20, time: 3661500, endTime: 3661500 },
  ];
  expect(segmentsToSrt(text, segments)).toBe(
    '1\n00:00:01,000 --> 00:00:05,000\nOne\n-> two.\n\n2\n01:01:01,500 --> 01:01:02,000\nThree.\n');
  expect(textWithTimestamps({ text, segments })).toContain('[00:01] One');
});

test('restores exported Markdown, including rules and headings inside notes', () => {
  const notes = [
    { id: 'a', title: 'First', text: 'one\n\n---\n\n# Not a note\n\ntwo', createdAt: 5, updatedAt: 6 },
    { id: 'b', title: '', text: 'Untitled note --> <!-- x -->', createdAt: 7, updatedAt: 8 },
    { id: 'c', title: 'Empty', text: '', createdAt: 9, updatedAt: 9 },
  ];
  expect(markdownToNotes(notesToMarkdown(notes, () => 'Jan 1'), 'x.md')).toMatchObject(notes);
  expect(markdownToNotes('plain text', 'ideas.md')).toMatchObject([{ title: 'ideas', text: 'plain text' }]);
  expect(markdownToNotes('', 'x.md')).toEqual([]);
});

test('summarizes with sentences from the note', () => {
  const text = 'The budget is tight. We need to review the budget. Nice weather.';
  const result = summarizeNote({ text, segments: [] });
  expect(result.actions).toEqual(['We need to review the budget.']);
  for (const sentence of [...result.summary, ...result.keyPoints]) expect(text).toContain(sentence);
});

test('uses the edit position to tell repeated sentences apart', () => {
  const segments = [{ start: 0, end: 6, time: 1000 }, { start: 7, end: 13, time: 5000 }];
  expect(shiftSegments(segments, 'Hello. Hello.', 'Hello.', 0)).toEqual([{ start: 0, end: 6, time: 5000 }]);
  expect(shiftSegments(segments, 'Hello. Hello.', 'Hello.', 6)).toEqual([{ start: 0, end: 6, time: 1000 }]);
  // A position that doesn't fit the change is ignored.
  expect(shiftSegments(segments, 'Hello. Hello.', 'Hello. Hello. Bye.', 0)).toEqual(segments);
});

test('removes generated timestamps from Markdown but not ones written in the note', () => {
  const text = '  [00:09] is literal. Call the bank.';
  const note = { id: 'a', title: 'T', text, segments: [{ start: 2, end: 21, time: 1000 }, { start: 22, end: 36, time: 5000 }] };
  const markdown = notesToMarkdown([note], null, { timestamps: true });
  expect(markdown).toContain('[00:01] [00:09] is literal. [00:05] Call the bank.');
  expect(markdownToNotes(markdown, 'x.md')[0].text).toBe(text.trim());
});

test('uses marked Markdown headers as boundaries around embedded legacy headings', () => {
  const text = 'Before\n\n---\n\n# Sample\n\n_1 word_\n\nhello';
  const notes = [{ id: 'a', title: 'Outer', text, createdAt: 5, updatedAt: 6 }];
  expect(markdownToNotes(notesToMarkdown(notes, () => 'Jan 1'), 'x.md')).toMatchObject(notes);
});
