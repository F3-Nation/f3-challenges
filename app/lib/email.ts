import { region } from "./region";
import { signInLink } from "./sign-in-link";
import { siteOrigin } from "./site";

// SendGrid over plain fetch. Only SEND_EMAIL=1 sends; anything else (local runs,
// staging) prints the code instead, so it needs no key.
export async function sendCode(to: string, code: string, signal?: AbortSignal): Promise<void> {
  if (process.env.SEND_EMAIL !== "1") {
    console.log(`Organizer sign-in code: ${code}`);
    return;
  }
  await send(
    [to],
    `${code} is your ${region.shortName} sign-in code`,
    `Your ${region.shortName} organizer code is ${code}. Or open this link and tap Sign in:\n\n${signInLink(siteOrigin(), to, code)}\n\nBoth work for 10 minutes, once. If you did not ask for this, ignore this email.`,
    signal,
  );
}

/** One plain-text email, with a separate copy for each address, so nobody sees the others. */
export async function send(to: string[], subject: string, text: string, signal?: AbortSignal): Promise<void> {
  const res = await fetch("https://api.sendgrid.com/v3/mail/send", {
    method: "POST",
    signal,
    headers: {
      Authorization: `Bearer ${process.env.SENDGRID_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      personalizations: to.map((email) => ({ to: [{ email }] })),
      from: { email: process.env.SENDGRID_FROM_EMAIL, name: region.challenge },
      subject,
      tracking_settings: {
        click_tracking: { enable: false, enable_text: false },
        open_tracking: { enable: false },
      },
      content: [{ type: "text/plain", value: text }],
    }),
  });
  if (!res.ok) throw new Error(`SendGrid answered ${res.status}`);
}
