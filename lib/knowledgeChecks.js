/**
 * lib/knowledgeChecks.js
 * ---------------------------------------------------------------
 * Course knowledge checks (the section quizzes with a right answer) must
 * never reach the coach. Eric's rule: the coach never receives a
 * knowledge-check question, option, answer or feedback line.
 *
 * Course files carry them inline, in the format of
 * knowledge-base/courses/tsb/course-content.md (a made-up example):
 *
 *   #### Section 1 — Knowledge check
 *   _These questions cover the sample section._
 *   **Q1.** Which colour is the sample sky? (Select one answer)
 *   - ✅ Blue
 *   - ❌ Green
 *   _Feedback (correct):_ Correct!
 *   _Feedback (incorrect):_ Not quite: ...
 *
 * Two guards:
 *   - stripKnowledgeChecks(markdown): what the courses store indexes. A
 *     block runs from a heading (## to ######) that names a knowledge
 *     check to the next heading of the same or a higher level (or the end
 *     of the file), and is removed whole.
 *   - hasKnowledgeCheck(text): what a search result is tested with. A
 *     store indexed before the strip still holds the blocks, so a chunk
 *     that carries any marked part of one is withheld from the coach.
 * ---------------------------------------------------------------
 */

const HEADING = /^(#{1,6})[ \t]+(.*)$/;
const NAMES_KNOWLEDGE_CHECK = /\bknowledge[ \t-]+check\b/i;

/** The heading level (1-6) of a markdown heading line, else 0. */
function headingLevel(line) {
    const m = HEADING.exec(line);
    return m ? m[1].length : 0;
}

// Level 2 and below: an H1 is the course title, and a course may be named
// after its final check (knowledge-base/courses/dummy-final-knowledge-check).
function isKnowledgeCheckHeading(line) {
    const m = HEADING.exec(line);
    return !!m && m[1].length >= 2 && NAMES_KNOWLEDGE_CHECK.test(m[2]);
}

/**
 * Remove every knowledge-check block from a course markdown file.
 * A file without one comes back unchanged (the same string).
 *
 * @param {string} markdown
 * @returns {{ text: string, blocks: number }}
 */
function stripKnowledgeChecks(markdown) {
    const src = String(markdown == null ? '' : markdown);
    const lines = src.split(/\r?\n/);
    if (!lines.some(isKnowledgeCheckHeading)) return { text: src, blocks: 0 };
    const eol = src.includes('\r\n') ? '\r\n' : '\n';
    const out = [];
    let blockLevel = 0; // > 0 while inside a block: the level of its heading
    let blocks = 0;
    const dropTrailingBlanks = () => { while (out.length && out[out.length - 1].trim() === '') out.pop(); };
    for (const line of lines) {
        if (isKnowledgeCheckHeading(line)) {
            blockLevel = headingLevel(line);
            blocks++;
            dropTrailingBlanks();
            continue;
        }
        const level = headingLevel(line);
        if (blockLevel && level && level <= blockLevel) {
            blockLevel = 0;
            if (out.length) out.push('');
        }
        if (!blockLevel) out.push(line);
    }
    dropTrailingBlanks();
    return { text: out.join(eol) + (/\n$/.test(src) ? eol : ''), blocks };
}

// Any one of these marks a text as holding (part of) a knowledge check.
const CHUNK_MARKERS = [
    /^[ \t]*#{2,6}[ \t]+.*\bknowledge[ \t-]+check\b/im,       // a block heading
    /^[ \t]*[-*+][ \t]+[✅❌✔✖☑☒]️?[ \t]/mu,             // an answer option marked right or wrong
    /_Feedback \((?:correct|incorrect)\):_/i,                 // a feedback label
    /^[ \t]*\*\*Q\d+\.\*\*/m,                                 // a question line
    /\((?:Select one answer|Select all that apply)\)/i        // an answer instruction
];

/** True when the text holds any marked part of a knowledge-check block. */
function hasKnowledgeCheck(text) {
    const s = String(text == null ? '' : text);
    return CHUNK_MARKERS.some((re) => re.test(s));
}

module.exports = { stripKnowledgeChecks, hasKnowledgeCheck };
