// Une capture annotée qui rejoint la note : depuis la barre d'appel, la carte, ou « /capture » écrit (2.26).
import { toast } from "./ui.js";
import { screenState, grabOnce, pickImage, hostFront } from "./screen.js";
import { openEditor } from "./shot.js";

export async function captureToNote(notes, sharing = null) {
  try {
    const k = screenState();
    const raw = k === "none" || k === "old" ? await pickImage() : await grabOnce(sharing);
    if (!raw) return false;
    hostFront();
    const r = await openEditor(raw);
    if (!r || !notes.addImage(new File([r.blob], r.name, { type: r.blob.type }), r.legend)) return false;
    toast("Capture jointe à la note.");
    return true;
  } catch (e) {
    if (e.settings) { try { window.CBNative?.openAccessibility?.(); } catch { /* application plus ancienne */ } }
    if (e.name !== "NotAllowedError") toast(e.message || "Capture impossible.", { kind: "err" });
    return false;
  }
}
