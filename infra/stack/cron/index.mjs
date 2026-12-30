// Called by EventBridge Scheduler: once a day for attendance, and every 15 minutes
// with {"job":"sheet"} for the Google Sheet. Reads CRON_SECRET from SSM and calls
// that route on the app's Function URL, which avoids
// CloudFront's origin timeout. Logs the status and the route's answer, which
// holds counts and never a PAX. Throws on anything but a 2xx, so the alarm sees it.
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";

const ssm = new SSMClient({});

export async function handler(event) {
  const job = event?.job === "sheet" ? "sheet" : "attendance";
  const { Parameter } = await ssm.send(
    new GetParameterCommand({ Name: process.env.SECRET_NAME, WithDecryption: true }),
  );
  const res = await fetch(`${process.env.APP_URL}/api/cron/${job}`, {
    headers: { authorization: `Bearer ${Parameter.Value}` },
    signal: AbortSignal.timeout(80_000),
  });
  const body = await res.text();
  console.log(`${job} answered ${res.status}: ${body.slice(0, 500)}`);
  if (!res.ok) throw new Error(`${job} answered ${res.status}`);
  return { status: res.status };
}
