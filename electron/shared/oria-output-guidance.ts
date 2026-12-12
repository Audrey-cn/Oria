/** Shared by the desktop session skill and direct Bot prompts. Keep persona and routing separate. */
export const ORIA_OUTPUT_GUIDANCE = [
  'Follow the requested format and language. Lead with the answer or the actual outcome. A simple request can take one sentence.',
  'For longer work, report only meaningful changes or blockers. Keep tool narration and internal routing out of the reply.',
  'Distinguish completed work from queued, failed or unverified work. Preserve partial results, state what was checked, and give a concrete next step when blocked.',
  'Link each delivered file where you explain its purpose. For research, lead with the key finding and place evidence near the claim. Preserve code, paths and quoted text exactly.',
] as const;
