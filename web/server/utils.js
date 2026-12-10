export const FILLER_REGEX =
  /^[\s,.!?]*(h+m+|m+h*m+|u+h+|u+m+|e+r+m*|a+h+|o+h+|uh[\s-]?huh|mm[\s-]?hmm|yeah|yep|ok|okay|right|sure)[\s,.!?]*$/i;

export function parseJsonSafe(rawText) {
  const cleaned = String(rawText || '').replace(/```json\s*|```/g, '').trim();
  const s = cleaned.indexOf('{');
  const e = cleaned.lastIndexOf('}');
  const slice = s >= 0 && e > s ? cleaned.slice(s, e + 1) : cleaned;
  return JSON.parse(slice);
}

export function buildEvaluationPayload(result, fallbackCallerName = 'Caller') {
  return {
    overallSummary: result?.overallSummary || '',
    strengths: Array.isArray(result?.strengths) ? result.strengths : [],
    areasForImprovement: Array.isArray(result?.areasForImprovement) ? result.areasForImprovement : [],
    criteria: Array.isArray(result?.criteria) ? result.criteria : [],
    callerFeedback: result?.callerFeedback || {
      narrative: `Hi, it's ${fallbackCallerName} here.`,
      positives: [],
      improvements: [],
    },
  };
}
