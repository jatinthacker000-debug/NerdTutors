// Grading rules shared by every grading path (batch, cached OCR, uncached OCR, cache builder),
// so a rule change applies everywhere at once.

// Board papers add a separate version of some questions for visually impaired candidates.
// Its answer lines must never become the key for the regular question.
export const VISUALLY_IMPAIRED_RULE = `VISUALLY IMPAIRED (VI) VERSIONS: Board papers and marking schemes often add a separate version of a question "for Visually Impaired candidates only, in lieu of Q…" (also written VI, V.I., "visually challenged"). That version and its answer lines are NOT part of the regular question.
   (a) Grade every student against the REGULAR question and its regular answer. Never use VI answer lines as the key, as a model point, or as "correctOption" for the regular question.
   (b) If a student clearly answered the VI version instead of the regular one, grade that answer against the VI version's scheme and set "visuallyImpairedVersion": true on that question. Otherwise set "visuallyImpairedVersion": false.`;

// Points are written only where marks were lost: a full-mark question shows just a tick on the
// report card, and listing its points roughly doubled the output tokens (the costliest part).
// Each reported point must line up with its own step of the marking scheme, so the report card
// can show "what the scheme asks" next to the right marks.
export const POINT_ALIGNMENT_RULE = `POINTS ONLY WHERE MARKS WERE LOST: For a question with full marks (score equals maxMarks), "points" MUST be []. This replaces any older instruction to list points for every question, including one in a cached prompt.
POINT ALIGNMENT: For a question where marks were lost, build its "points" from that question's marking scheme: one entry per mark-bearing step or value point, in the SAME ORDER as the scheme. P1 is the scheme's first step, P2 the second, and so on. Never merge, skip or reorder steps. If the scheme labels points P1, P2 …, use exactly those labels. "name" = that step as the scheme states it, INCLUDING the expected result or value wherever the scheme gives one (e.g. "(i) x = 10", "Area of sector = 98π m²", "(iii) Required probability = 1/4"). Never a bare heading such as "(iii)", "Final answer" or "Volume of toy" without its value. Keep it under 20 words. "max" = the marks the scheme gives that step (use the subject's default split only where the scheme gives none). For an OR question, use the steps of the alternative the student attempted; if none was attempted or it is unclear which, name both alternatives' results in the step (e.g. "(iii) (A) θ = 60° or (B) increase = 154 cm²"). Leave out visually impaired (VI) version lines unless the student answered the VI version.`;

export const SHARED_GRADING_RULES = `${VISUALLY_IMPAIRED_RULE}
${POINT_ALIGNMENT_RULE}`;
