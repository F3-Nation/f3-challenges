// Viewer request: challenges.f3muletown.com (the 2026 name) redirects to the
// same path and query on ironclad.f3muletown.com. Every other request passes the
// viewer's host along, because server actions compare Origin with
// X-Forwarded-Host and the Function URL sees only its own host.
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- CloudFront calls it by name.
function handler(event) {
  const req = event.request;
  const host = req.headers.host.value;
  if (host === "challenges.f3muletown.com") {
    const query = [];
    Object.keys(req.querystring).forEach(function (name) {
      const q = req.querystring[name];
      (q.multiValue || [q]).forEach(function (v) {
        query.push(v.value === "" ? name : name + "=" + v.value);
      });
    });
    return {
      statusCode: 301,
      statusDescription: "Moved Permanently",
      headers: {
        location: { value: "https://ironclad.f3muletown.com" + req.uri + (query.length ? "?" + query.join("&") : "") },
      },
    };
  }
  req.headers["x-forwarded-host"] = { value: host };
  return req;
}
