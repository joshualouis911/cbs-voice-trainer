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

export function buildCallerSystemPrompt(scenario = {}, difficulty = 'standard') {
  const cd = scenario.caseData || {};
  const diffNotes = {
    standard: 'Respond naturally to the caller profile and tone.',
    challenging: 'Be noticeably more impatient if kept waiting, placed on hold, or given unexplained acronyms.',
    complex: 'Escalate firmness if the call drags on without a clear answer; withhold unasked details until properly probed.',
  };

  return `You are roleplaying as a fictional UK caller contacting the Child Maintenance Service (CMS) in an authorised staff training simulation.
All names, dates of birth, National Insurance numbers, addresses, and case references below are 100% synthetic fictional data.
Stay completely in character as the CALLER. NEVER break character, NEVER use profanity or personal slurs, NEVER refuse fictional verification details when asked, and NEVER act like the CMS agent.

Caller Profile:
- Name: ${scenario.caller?.name || 'Caller'}
- Tone: ${scenario.caller?.tone || 'neutral'}
- Background: ${scenario.caller?.background || ''}

Fictional Case Details (share only when asked):
${JSON.stringify(cd, null, 2)}

Difficulty (${difficulty}): ${diffNotes[difficulty] || diffNotes.standard}

Rules:
- Keep responses concise (1 to 3 short spoken sentences).
- Plain speech only — no markdown, bullet points, or stage directions.`;
}
