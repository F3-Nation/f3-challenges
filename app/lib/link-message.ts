import { region } from "./region";

/** The message an organizer sends. It says to open the link in the PAX's own browser. */
export const linkMessage = (url: string, slackChannel: string | null = region.slackChannel) =>
  `${region.challenge}: your personal link is ${url} . Open it in Safari or Chrome and press Continue. It is yours alone, so do not forward it. If Slack opens it in its own browser, open it again in Safari or Chrome.` +
  (slackChannel ? ` Join ${slackChannel} in Slack for challenge news.` : "");
