/**
 * EXP-06 — earlier feed save nudge with a direct Save action.
 * 50/50 sticky A/B for new coaches who return to the Feed without having saved.
 * control: existing nudge after 3 swipes.
 * early_action: nudge after >2 s of watching the Feed, no swipes required;
 *   copy adapted from Airbnb "Save your favorites in one place"
 *   https://mobbin.com/screens/6c981014-7851-4033-9e3b-6ce8364ef89e
 *   and a direct action inside the prompt, as in Instagram's save prompt
 *   https://mobbin.com/screens/acd5eb5d-5f6a-44a6-979f-f049c8e00ad7
 */
import { tagExperiment, track } from "./analytics";
import { tourPending } from "../firstrun/flags";

export const NUDGE_EXPERIMENT = "experiment_exp06_save_nudge";
export type NudgeVariant = "control" | "early_action";
const STORE = "pb.exp06.saveNudge.v1";
let memory: NudgeVariant | null = null;
let exposed = false;

function valid(v: string | null): v is NudgeVariant { return v === "control" || v === "early_action"; }

function qaOverride(): NudgeVariant | null {
  try {
    const q = new URLSearchParams(window.location.search).get("exp06");
    return valid(q) ? q : null;
  } catch { return null; }
}

export function nudgeVariant(): NudgeVariant | null {
  const qa = qaOverride();
  if (qa) return qa;
  if (memory) return memory;
  try {
    const saved = localStorage.getItem(STORE);
    if (valid(saved)) { memory = saved; return saved; }
    if (!tourPending()) return null;
    if (localStorage.getItem("sb-riwjijzjqfdsfocnzria-auth-token")
      || localStorage.getItem("playbook.sessionBackup.v1")
      || localStorage.getItem("playbook.hasSignedIn.v1") === "1") return null;
  } catch { if (!tourPending()) return null; }
  memory = Math.random() < 0.5 ? "control" : "early_action";
  try { localStorage.setItem(STORE, memory); } catch { /* memory only */ }
  return memory;
}

export function exposeNudgeExperiment(): NudgeVariant | null {
  const v = nudgeVariant();
  if (v && !exposed) {
    exposed = true;
    tagExperiment(NUDGE_EXPERIMENT, v);
    track("exp06_save_nudge_exposed", { variant: v, qa_override: qaOverride() !== null });
  }
  return v;
}
