export const MAX_FLUX_PROMPT_CHARS = 1800;

const RESEARCH_CONTEXT_HEADER =
  "\n\nCurrent public-web visual reference context (use for factual grounding only; do not imitate protected artwork):\n";

export function buildBoundedFluxPrompt(prompt, researchContext = "", maxLength = MAX_FLUX_PROMPT_CHARS) {
  if (typeof prompt !== "string" || !prompt.trim()) {
    throw new TypeError("An image prompt is required.");
  }
  if (!Number.isSafeInteger(maxLength) || maxLength < 1 || maxLength > 2048) {
    throw new RangeError("The maximum image prompt length must be between 1 and 2048 characters.");
  }

  const basePrompt = prompt.trim();
  if (basePrompt.length > maxLength) {
    throw new RangeError(`Image prompt must be no longer than ${maxLength} characters.`);
  }
  if (typeof researchContext !== "string" || !researchContext.trim()) {
    return basePrompt;
  }

  const remaining = maxLength - basePrompt.length - RESEARCH_CONTEXT_HEADER.length;
  if (remaining <= 0) return basePrompt;
  return basePrompt + RESEARCH_CONTEXT_HEADER + researchContext.trim().slice(0, remaining);
}
