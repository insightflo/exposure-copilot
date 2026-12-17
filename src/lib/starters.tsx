// Starter prompts shown on a new chat. Every starter is backed by the
// Exposure stage-4 tools, so it produces a live operational screen.
export const STARTERS = [
  {
    displayText: "What's exposed today?",
    prompt:
      "Give me today's fleet exposure posture. Show the key numbers, the riskiest exposures, and what we should do next.",
  },
  {
    displayText: "Plan today's patches",
    prompt:
      "Draft today's patch plan with 6 slots. Prioritize exploited and overdue exposures and show what the plan would close.",
  },
  {
    displayText: "Show overdue and exploited exposures",
    prompt:
      "List our open exposures ordered by risk. Highlight which ones are exploited or overdue and include fix-by days.",
  },
  {
    displayText: "Explain our most severe advisory",
    prompt:
      "Show me our most severe active advisory and which of our deployments are exposed to it now.",
  },
];
