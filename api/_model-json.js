// ============================================
// Shared helpers for Gemini grading endpoints.
// Files starting with "_" are not exposed as API routes on Vercel.
// ============================================

/**
 * Parse the JSON object a model returned.
 * Strips markdown fences, keeps only the outermost {...}, and if JSON.parse
 * fails because of stray LaTeX backslashes (e.g. "\sqrt", "\pi", "\cdot"),
 * escapes those backslashes and tries once more.
 */
export function parseModelJson(text) {
    const clean = String(text || "").replace(/```json|```/gi, "").trim();
    const firstBrace = clean.indexOf('{');
    const lastBrace = clean.lastIndexOf('}');
    const jsonStr = (firstBrace !== -1 && lastBrace !== -1) ? clean.substring(firstBrace, lastBrace + 1) : clean;
    try {
        return JSON.parse(jsonStr);
    } catch (firstErr) {
        // Escape every backslash that does not start a valid JSON escape sequence.
        const repaired = jsonStr.replace(/\\u(?![0-9a-fA-F]{4})/g, '\\\\u').replace(/\\(?!["\\/bfnrtu])/g, '\\\\');
        if (repaired === jsonStr) throw firstErr;
        try {
            return JSON.parse(repaired);
        } catch (_) {
            throw firstErr;
        }
    }
}

/**
 * Read project and location from an explicit cache resource name:
 * "projects/<project>/locations/<location>/cachedContents/<id>".
 * Returns null for anything else (no cache, "implicit-argon-cache", AI Studio names).
 */
export function parseCacheResource(cachedContentId) {
    const m = String(cachedContentId || "").match(/projects\/([^/]+)\/locations\/([^/]+)\/cachedContents\/[^/\s]+/);
    return m ? { projectId: m[1], location: m[2] } : null;
}

/** Vertex AI host for a location ("global", "us", "eu" or a region such as "us-central1"). */
export function vertexHostForLocation(location) {
    if (location === "global") return "aiplatform.googleapis.com";
    if (location === "us") return "aiplatform.us.rep.googleapis.com";
    if (location === "eu") return "aiplatform.eu.rep.googleapis.com";
    return `${location}-aiplatform.googleapis.com`;
}

/** Plain-text maths instruction shared by every grading prompt. */
export const PLAIN_MATH_NOTATION_RULE = "Write all mathematical expressions in plain Unicode text (√ ² ³ × ÷ π θ ≠ ≤ ≥ ∠ △ ∥ ⊥ ½). NEVER use LaTeX, $ signs or backslashes in any JSON string.";
