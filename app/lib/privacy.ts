// The privacy sentences, the same everywhere. They are code, not editable text,
// so an edit cannot promise privacy the app does not give.
// With a Google Sheet, its link shows the same entries to anyone who has it.
const seen = (what: string, sheet = false) =>
  `Signed-in PAX${sheet ? ", and anyone with the link to the Google Sheet," : ""} can see ${what}. Notes stay between you and organizers.`;
export const SEEN = seen("what you log");
export const LIST_SEEN = seen("this list");
export const seenText = (sheet: boolean) => (sheet ? seen("your F3 name and what you log", true) : SEEN);
export const listSeenText = (sheet: boolean) => (sheet ? seen("this list", true) : LIST_SEEN);
export const NOTE_SEEN = "Only you and organizers see this.";
export const notesOnlyFor = (name: string) => `Notes are only for ${name} and organizers.`;
export const WEIGHT_SEEN =
  "Only this page shows your weights, and anyone who opens your personal link can see them. Others can see that you finished, and that your weights earned the points.";
