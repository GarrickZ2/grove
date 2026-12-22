/** What a message that starts an App looks like; the user finishes the sentence. */
export const OWN_APP_PROMPT = "Make me a Grove App that ";

export const APP_STARTERS = [
  { title: "Track something", prompt: "Make me a Grove App that tracks my subscriptions: what each one costs, when it renews, and the total per month." },
  { title: "Work something out", prompt: "Make me a Grove App that splits a trip’s costs between friends and shows who owes whom." },
  { title: "Look through a folder", prompt: "Make me a Grove App that lists the PDFs in my Downloads folder and lets me tag and search them." },
  { title: "Follow a website", prompt: "Make me a Grove App that shows this week’s weather for the cities I pick." },
];

/** A starter nobody has edited: picking another one replaces it. */
export function isUntouchedStarter(text: string): boolean {
  const written = text.trim();
  return written === OWN_APP_PROMPT.trim() || APP_STARTERS.some(({ prompt }) => prompt === written);
}
