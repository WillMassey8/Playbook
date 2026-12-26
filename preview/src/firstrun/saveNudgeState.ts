/** PLA-55: shared flags between the Feed save nudge and the sign-in sheet open logic. */
export const nudgeState = {
  /** True while the nudge is on screen. */
  onScreen: false,
  /** Set when Save is tapped while the nudge shows. */
  saveTap: false,
};

/** True if the sign-in sheet now opening came from a Save tap on the nudge. */
export function consumeNudgeSaveTap(): boolean {
  const v = nudgeState.saveTap || nudgeState.onScreen;
  nudgeState.saveTap = false;
  return v;
}
