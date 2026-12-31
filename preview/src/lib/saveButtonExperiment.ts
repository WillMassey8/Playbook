/**
 * EXP-04 — feed Save button appearance, 50/50 A/B for new coaches in the first-run tour.
 * control: existing white Save to Playbook button.
 * accent:  high-contrast rounded accent Save pill, copied from Pinterest's red Save pill
 *          (Mobbin: https://mobbin.com/screens/7f06937b-9b69-4bd0-9115-626ab2328a54),
 *          using PlaySave burnt orange and chalk.
 * Only appearance changes; the same button runs the same save flow.
 */
import { useEffect } from "react";
import { tagExperiment, track } from "./analytics";
import { tourPending } from "../firstrun/flags";

export const SAVE_BUTTON_EXPERIMENT = "experiment_exp04_save_button";
type Variant = "control" | "accent";
const STORE = "pb.exp04.saveButton.v1";
let memory: Variant | null = null;
let tagged: Variant | null = null;

function valid(v: string | null): v is Variant { return v === "control" || v === "accent"; }

function signedInDevice(): boolean {
  try {
    return !!localStorage.getItem("sb-riwjijzjqfdsfocnzria-auth-token")
      || !!localStorage.getItem("playbook.sessionBackup.v1")
      || localStorage.getItem("playbook.hasSignedIn.v1") === "1";
  } catch { return false; }
}

export function peekSaveButtonVariant(): Variant | null {
  try {
    const qa = new URLSearchParams(window.location.search).get("exp04");
    if (valid(qa)) return qa;
  } catch { /* ignore */ }
  try {
    const saved = localStorage.getItem(STORE);
    if (valid(saved)) return saved;
  } catch { /* ignore */ }
  if (memory) return memory;
  try {
    if (!tourPending()) return null;
    // Existing coaches already signed in before the tour stay outside this test.
    if (memory === null && signedInDevice()) return null;
  } catch { return null; }
  const v: Variant = Math.random() < 0.5 ? "control" : "accent";
  memory = v;
  try { localStorage.setItem(STORE, v); } catch { /* memory only */ }
  return v;
}

export function useSaveButtonExperiment(isActive: boolean, unsaved: boolean): Variant | null {
  const variant = peekSaveButtonVariant();
  useEffect(() => {
    if (!isActive || !unsaved || !variant || tagged === variant) return;
    tagged = variant;
    try {
      tagExperiment(SAVE_BUTTON_EXPERIMENT, variant);
      track("exp04_save_button_exposed", { variant });
    } catch { /* analytics optional */ }
  }, [isActive, unsaved, variant]);
  return variant;
}
