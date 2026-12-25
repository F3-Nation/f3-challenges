import { region } from "./region";

// SendGrid over plain fetch. Only SEND_EMAIL=1 sends; anything else (local runs,
// staging) prints the code instead, so it needs no key.
export async function sendCode(to: string, code: string, signal?: AbortSignal): Promise<void> {
  if (process.env.SEND_EMAIL !== "1") {
    console.log(`Organizer sign-in code: ${code}`);
    return;
  }
  const res = await fetch("https://api.sendgrid.com/v3/mail/send", {
    method: "POST",
    signal,
    headers: {
      Authorization: `Bearer ${process.env.SENDGRID_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: to }] }],
      from: { email: process.env.SENDGRID_FROM_EMAIL, name: region.challenge },
      subject: `${code} is your ${region.shortName} sign-in code`,
      tracking_settings: {
        click_tracking: { enable: false, enable_text: false },
        open_tracking: { enable: false },
      },
      content: [
        {
          type: "text/plain",
          value: `Your ${region.shortName} organizer code is ${code}. It works for 10 minutes. If you did not ask for it, ignore this email.`,
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(`SendGrid answered ${res.status}`);
}
