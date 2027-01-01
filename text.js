// Pure text helpers. Exposed as window.RecorderText in the browser and via require() in Node tests.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RecorderText = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Spoken (English) commands and the text they produce.
  const VOICE_COMMANDS = {
    'new paragraph': '\n\n',
    'new line': '\n',
    'period': '.',
    'full stop': '.',
    'comma': ',',
    'question mark': '?',
    'exclamation mark': '!',
    'exclamation point': '!',
    'semicolon': ';',
    'colon': ':',
  };
  const COMMAND_PATTERN = new RegExp(
    '[ \\t]*\\b(' + Object.keys(VOICE_COMMANDS).map(function (phrase) {
      return phrase.replace(' ', '\\s+');
    }).join('|') + ')\\b[ \\t]*',
    'gi'
  );
  const LETTER = /\p{L}/u;
  const WORD_CHAR = /[\p{L}\p{N}]/u;

  function supportsVoiceCommands(lang) {
    return /^en(-|$)/i.test(lang || '');
  }

  function applyVoiceCommands(text) {
    return String(text || '')
      .replace(COMMAND_PATTERN, function (match, phrase) {
        const output = VOICE_COMMANDS[phrase.toLowerCase().replace(/\s+/g, ' ')];
        return output.charAt(0) === '\n' ? output : output + ' ';
      })
      .replace(/[ \t]+(?=[.,;:?!])/g, '')
      .replace(/[ \t]*\n[ \t]*/g, '\n')
      .replace(/[ \t]{2,}/g, ' ');
  }

  // Tracks whether the next letter starts a sentence: 'start', 'end' (just after . ? !) or 'mid'.
  function nextSentenceState(state, ch) {
    if (ch === '\n') return 'start';
    if (ch === '.' || ch === '?' || ch === '!') return 'end';
    if (ch === ' ' || ch === '\t') return state === 'end' ? 'start' : state;
    if (WORD_CHAR.test(ch)) return 'mid';
    return state;
  }

  // Capitalizes sentence starts in `text`, using the preceding text for context.
  function capitalizeSentences(text, before) {
    const context = String(before || '');
    let state = context.length > 200 ? 'mid' : 'start';
    for (const ch of context.slice(-200)) state = nextSentenceState(state, ch);
    let out = '';
    for (const ch of String(text || '')) {
      if (state === 'start' && LETTER.test(ch)) {
        out += ch.toUpperCase();
        state = 'mid';
      } else {
        out += ch;
        state = nextSentenceState(state, ch);
      }
    }
    return out;
  }

  // Returns the text to append to `base` for a recognized phrase, including a separating
  // space when needed. With voiceCommands, spoken punctuation is converted and sentences capitalized.
  function speechSuffix(base, transcript, options) {
    const formatted = Boolean(options && options.voiceCommands);
    let text = String(transcript || '').trim();
    if (formatted) text = applyVoiceCommands(text).replace(/^[ \t]+|[ \t]+$/g, '');
    if (!base) text = text.replace(/^\s+/, '');
    if (!text) return '';
    if (base && !/\s$/.test(base) && !/^[\s.,;:?!]/.test(text)) text = ' ' + text;
    return formatted ? capitalizeSentences(text, base) : text;
  }

  function joinText(first, second) {
    if (!first) return second || '';
    if (!second) return first;
    return /\s$/.test(first) || /^\s/.test(second) ? first + second : first + ' ' + second;
  }

  function countWords(text) {
    return String(text || '').split(/\s+/).filter(function (token) {
      return WORD_CHAR.test(token);
    }).length;
  }

  function pluralize(count, noun) {
    return count + ' ' + noun + (count === 1 ? '' : 's');
  }

  function formatDuration(ms) {
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = String(total % 60).padStart(2, '0');
    return hours ? hours + ':' + String(minutes).padStart(2, '0') + ':' + seconds : minutes + ':' + seconds;
  }

  // First line of the text, shortened at a word boundary.
  function summarize(text, maxLength) {
    const limit = maxLength || 40;
    const line = String(text || '').trim().split('\n')[0].replace(/\s+/g, ' ');
    if (line.length <= limit) return line;
    const cut = line.slice(0, limit + 1);
    const lastSpace = cut.lastIndexOf(' ');
    const short = lastSpace > limit / 2 ? cut.slice(0, lastSpace) : line.slice(0, limit);
    return short.replace(/[\s.,;:?!-]+$/, '') + '…';
  }

  function noteTitle(note) {
    return String(note.title || '').trim() || summarize(note.text) || 'Untitled note';
  }

  function slugify(text) {
    return String(text || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/, '');
  }

  // ---- Search ----

  // Returns every place `query` occurs in `text` as [{ start, end }], ignoring case and differences in spacing.
  function findMatches(text, query) {
    const words = String(query || '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const pattern = new RegExp(words.map(function (word) {
      return word.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    }).join('\\s+'), 'giu');
    return Array.from(String(text || '').matchAll(pattern), function (match) {
      return { start: match.index, end: match.index + match[0].length };
    });
  }

  // The text around a match, as [before, match, after].
  function matchSnippet(text, match) {
    const from = Math.max(0, match.start - 40);
    const to = Math.min(text.length, match.end + 80);
    const before = text.slice(from, match.start);
    const after = text.slice(match.end, to);
    return [
      (from > 0 ? '…' + before.replace(/^\S*\s/, '') : before),
      text.slice(match.start, match.end),
      (to < text.length ? after.replace(/\s\S*$/, '') + '…' : after),
    ];
  }

  // ---- Timestamped segments: { start, end, time, endTime, recording } ----
  // `start` and `end` are positions in the note's text; `time` and `endTime` are milliseconds into the recording.

  // Moves segments along with an edit, so timestamps survive corrections. Segments whose text was removed are dropped.
  // `editStart` picks the edited copy when repeated text makes the change ambiguous.
  function shiftSegments(segments, oldText, newText, editStart) {
    const limit = Math.min(oldText.length, newText.length);
    let prefix = 0;
    while (prefix < limit && oldText[prefix] === newText[prefix]) prefix++;
    let suffix = 0;
    while (suffix < limit - prefix && oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]) suffix++;
    if (editStart < prefix) {
      let tail = 0;
      while (tail < limit - editStart && oldText[oldText.length - 1 - tail] === newText[newText.length - 1 - tail]) tail++;
      // Only if it explains the change just as well.
      if (editStart + tail === prefix + suffix) {
        prefix = editStart;
        suffix = tail;
      }
    }
    const oldEnd = oldText.length - suffix;
    const newEnd = newText.length - suffix;
    const delta = newText.length - oldText.length;
    let position = 0;
    return segments.map(function (segment) {
      // When an edit spans several segments, the first one gets the new text.
      const start = Math.max(position, segment.start >= oldEnd ? segment.start + delta : Math.min(segment.start, newEnd));
      const end = segment.end <= prefix ? segment.end : segment.end >= oldEnd ? segment.end + delta : newEnd;
      position = end;
      return Object.assign({}, segment, { start: start, end: end });
    }).filter(function (segment) {
      return newText.slice(segment.start, segment.end).trim();
    });
  }

  function offsetSegments(segments, offset) {
    return segments.map(function (segment) {
      return Object.assign({}, segment, { start: segment.start + offset, end: segment.end + offset });
    });
  }

  // Estimated speaking time, for phrases that only arrive once they are finished.
  function estimateSpeechMs(text) {
    return countWords(text) * 400;
  }

  // Like formatDuration, but always with two-digit minutes: 01:05.
  function formatTimestamp(ms) {
    const text = formatDuration(ms);
    return text.length < 5 ? '0' + text : text;
  }

  // Returns the text with timestamp markers, and where in it each marker was put.
  function addTimestamps(note) {
    let out = '';
    let position = 0;
    const stamps = [];
    (note.segments || []).forEach(function (segment) {
      out += note.text.slice(position, segment.start);
      stamps.push(out.length);
      out += '[' + formatTimestamp(segment.time) + '] ';
      position = segment.start;
    });
    return { text: out + note.text.slice(position), stamps: stamps };
  }

  function textWithTimestamps(note) {
    return addTimestamps(note).text;
  }

  // Removes the markers found at the recorded places, leaving timestamps that are part of the note itself.
  function removeTimestamps(text, stamps) {
    let out = '';
    let position = 0;
    (Array.isArray(stamps) ? stamps : []).forEach(function (stamp) {
      if (!Number.isInteger(stamp) || stamp < position) return;
      const marker = /^\[(\d+:)?\d\d:\d\d\]( |$)/.exec(text.slice(stamp));
      if (!marker) return;
      out += text.slice(position, stamp);
      position = stamp + marker[0].length;
    });
    return out + text.slice(position);
  }

  function formatSrtTime(ms) {
    const total = Math.max(0, Math.round(ms));
    const pad = function (value, length) { return String(value).padStart(length, '0'); };
    return pad(Math.floor(total / 3600000), 2) + ':' + pad(Math.floor(total / 60000) % 60, 2) + ':' +
      pad(Math.floor(total / 1000) % 60, 2) + ',' + pad(total % 1000, 3);
  }

  // Subtitles for the segments of one recording.
  function segmentsToSrt(text, segments) {
    return segments.map(function (segment, index) {
      const next = segments[index + 1];
      let end = Math.max(segment.endTime, segment.time + 500);
      if (next && next.time > segment.time) end = Math.min(end, next.time);
      // Blank lines and arrows have a special meaning in SRT.
      const caption = text.slice(segment.start, segment.end).trim().replace(/\s*\n\s*/g, '\n').replaceAll('-->', '->');
      return (index + 1) + '\n' + formatSrtTime(segment.time) + ' --> ' + formatSrtTime(end) + '\n' + caption + '\n';
    }).join('\n');
  }

  // ---- Markdown ----

  // The comment after a note's details is invisible when rendered and lets the note be imported again.
  function markdownMarker(note, stamps) {
    const data = {
      id: note.id,
      untitled: !String(note.title || '').trim(),
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      duration: note.duration,
    };
    if (stamps.length) data.stamps = stamps;
    return '<!-- open-recorder ' + JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e') + ' -->';
  }

  function notesToMarkdown(notes, formatDate, options) {
    const timestamps = Boolean(options && options.timestamps);
    return notes.map(function (note) {
      const details = [];
      if (formatDate && note.createdAt) details.push(formatDate(note.createdAt));
      details.push(pluralize(countWords(note.text), 'word'));
      if (note.duration >= 1000) details.push(formatDuration(note.duration) + ' recorded');
      const clips = (note.clips || []).length;
      if (clips) details.push(pluralize(clips, 'audio clip') + ' (not included)');
      const body = timestamps ? addTimestamps(note) : { text: String(note.text || ''), stamps: [] };
      // Marker positions are relative to the trimmed text.
      const lead = body.text.length - body.text.trimStart().length;
      const stamps = body.stamps.map(function (stamp) { return stamp - lead; });
      return '# ' + noteTitle(note) + '\n\n_' + details.join(' · ') + '_\n' + markdownMarker(note, stamps) + '\n\n' +
        body.text.trim() + '\n';
    }).join('\n---\n\n');
  }

  function hash(text) {
    let a = 0x811c9dc5;
    let b = 0x1b873593;
    for (let i = 0; i < text.length; i++) {
      a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
      b = Math.imul(b ^ text.charCodeAt(i), 0x5bd1e995);
      b ^= b >>> 15;
    }
    return (a >>> 0).toString(36) + (b >>> 0).toString(36);
  }

  // Reads notes from an export, including ones made before exports had markers. Any other Markdown becomes one note.
  // Notes without a stored id get one based on their content, so importing the same file twice finds them again.
  function markdownToNotes(markdown, filename) {
    const source = String(markdown || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const header = /(^|\n---\n\n)# (.*)\n\n_[^\n]*\d words?(?=[ _])[^\n]*_\n(?:<!-- open-recorder (\{.*\}) -->\n)?\n/g;
    const markedHeader = /(^|\n---\n\n)# (.*)\n\n_[^\n]*\d words?(?=[ _])[^\n]*_\n<!-- open-recorder (\{.*\}) -->\n\n/g;
    let found = Array.from(source.matchAll(markedHeader));
    // Once a marked export is identified, marked headers are the note boundaries.
    // This avoids treating an embedded legacy heading in a note as another note.
    if (!found.length || found[0].index !== 0) found = [];
    if (!found.length) found = Array.from(source.matchAll(header));
    if (!found.length || found[0].index !== 0) {
      const text = source.trim();
      if (!text) return [];
      const heading = /^# +(.+)\n+/.exec(text);
      return [{
        id: 'md-' + hash(text),
        title: heading ? heading[1].trim() : String(filename || '').replace(/\.[^.]*$/, ''),
        text: heading ? text.slice(heading[0].length) : text,
      }];
    }
    return found.map(function (match, index) {
      const end = index + 1 < found.length ? found[index + 1].index : source.length;
      const text = source.slice(match.index + match[0].length, end).trim();
      let data = {};
      try {
        data = JSON.parse(match[3] || '{}');
      } catch (e) { /* An edited marker: treat the note as one without it. */ }
      return Object.assign({}, data, {
        id: typeof data.id === 'string' && data.id ? data.id : 'md-' + hash(match[2] + '\n' + text),
        title: data.untitled ? '' : match[2].trim(),
        text: removeTimestamps(text, data.stamps),
      });
    });
  }

  // ---- Summary ----

  const COMMON_WORDS = new Set(('about after again also although always another because been before being between both ' +
    'could does doing done down each even every from going have having here into itself just like made make many maybe ' +
    'more most much must need only other over really said same should some something still such than that their them ' +
    'then there these they thing things think this those through very want well were what when where which while will ' +
    'with would your').split(' '));
  const ACTION = new RegExp('\\b(need(s)? to|have to|has to|must|should|remember to|don[’\']t forget|to-?do|action item|' +
    'follow up|let[’\']s|make sure|(I|we)([’\']ll| will))\\b|' +
    '^(please )?(add|ask|book|buy|call|check|email|finish|fix|order|pay|plan|prepare|schedule|send|talk to|write)\\b', 'i');

  // Sentences in order. Speech without punctuation is divided where the recognizer paused instead.
  function splitSentences(text, segments) {
    let source = String(text || '');
    if (!/[.!?…](\s|$)/.test(source)) {
      (segments || []).slice().reverse().forEach(function (segment) {
        source = source.slice(0, segment.start) + '\n' + source.slice(segment.start);
      });
    }
    return source.replace(/([.!?…])\s+/g, '$1\n').split('\n').map(function (sentence) {
      return sentence.trim();
    }).filter(countWords);
  }

  // Picks sentences from the text by how often their words occur; nothing is rewritten.
  function summarizeNote(note) {
    const sentences = splitSentences(note.text, note.segments);
    const keywords = sentences.map(function (sentence) {
      return Array.from(new Set((sentence.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter(function (word) {
        return word.length > 3 && !COMMON_WORDS.has(word);
      })));
    });
    const counts = new Map();
    keywords.forEach(function (words) {
      words.forEach(function (word) { counts.set(word, (counts.get(word) || 0) + 1); });
    });
    const ranked = keywords.map(function (words, index) {
      const score = words.reduce(function (sum, word) { return sum + counts.get(word); }, 0);
      return { index: index, score: score / Math.sqrt(words.length + 4) };
    }).sort(function (a, b) { return b.score - a.score || a.index - b.index; });
    const pick = function (from, to) {
      return ranked.slice(from, to).map(function (item) { return item.index; })
        .sort(function (a, b) { return a - b; })
        .map(function (index) { return sentences[index]; });
    };
    const summaryLength = sentences.length > 5 ? 2 : 1;
    return {
      summary: pick(0, summaryLength),
      keyPoints: pick(summaryLength, summaryLength + Math.min(5, Math.ceil(sentences.length / 3))),
      actions: sentences.filter(function (sentence) { return ACTION.test(sentence); }),
    };
  }

  return {
    supportsVoiceCommands: supportsVoiceCommands,
    applyVoiceCommands: applyVoiceCommands,
    capitalizeSentences: capitalizeSentences,
    speechSuffix: speechSuffix,
    joinText: joinText,
    countWords: countWords,
    pluralize: pluralize,
    formatDuration: formatDuration,
    summarize: summarize,
    noteTitle: noteTitle,
    slugify: slugify,
    findMatches: findMatches,
    matchSnippet: matchSnippet,
    shiftSegments: shiftSegments,
    offsetSegments: offsetSegments,
    estimateSpeechMs: estimateSpeechMs,
    formatTimestamp: formatTimestamp,
    textWithTimestamps: textWithTimestamps,
    segmentsToSrt: segmentsToSrt,
    notesToMarkdown: notesToMarkdown,
    markdownToNotes: markdownToNotes,
    summarizeNote: summarizeNote,
  };
});
