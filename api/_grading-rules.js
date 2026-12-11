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

// Internal-choice (OR) questions used to come back as "Q6" for some students and "Q6(i)"/"Q6(ii)"
// for others, which split one question across several columns of the question matrix.
// Every script must label the same choice question the same way.
export const INTERNAL_CHOICE_LABEL_RULE = `INTERNAL CHOICE (OR) QUESTION LABELS: Some questions offer alternatives joined by "OR"; the student answers only one. Label them the same way on every answer sheet:
   (a) "questionNumber" = the question number followed by the alternative the student answered: use the scheme's own label for the alternatives if it has one ((A)/(B), (a)/(b), (i)/(ii)), otherwise (i) for the first alternative and (ii) for the second. E.g. "Q6(i)" or "Q6(ii)", never a bare "Q6" for a question that has alternatives. If the OR is inside a sub-part, put the alternative after the sub-part: "Q34(c)(i)" / "Q34(c)(ii)".
   (b) Output exactly ONE entry per choice question, for the alternative attempted, with that alternative's maxMarks. Never output both alternatives, and never count both in totalScore or totalMaxMarks.
   (c) If the student attempted both alternatives, grade only the one attempted first (CBSE rule) and label it accordingly.
   (d) If neither alternative was attempted, output the first alternative's label (e.g. "Q6(i)") with score 0.
   (e) Questions without alternatives keep their plain labels (Q1, Q3(a), Q3(b) …); do not add (i)/(ii) to them.`;

export const SHARED_GRADING_RULES = `${VISUALLY_IMPAIRED_RULE}
${POINT_ALIGNMENT_RULE}
${INTERNAL_CHOICE_LABEL_RULE}`;
