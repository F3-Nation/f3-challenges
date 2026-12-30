import { region } from "./region";

// The privacy sentences, the same everywhere. They are code, not editable text,
// so an edit cannot promise privacy the app does not give.
// A region with a Google Sheet shows the same entries there, without the notes.
export const whoSees = (sheet: boolean) => (sheet ? "Signed-in PAX, and anyone with the link to the Google Sheet," : "Signed-in PAX");
const WHO = whoSees(Boolean(region.sheet));
export const SEEN = `${WHO} can see what you log. Notes stay between you and organizers.`;
export const LIST_SEEN = `${WHO} can see this list. Notes stay between you and organizers.`;
export const NOTE_SEEN = "Only you and organizers see this.";
export const notesOnlyFor = (name: string) => `Notes are only for ${name} and organizers.`;
