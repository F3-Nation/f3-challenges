// Viewer request: an old address (OLD) redirects to the same path and query on
// the site's own address (SITE). Every other request passes the viewer's host
// along, because server actions compare Origin with X-Forwarded-Host and the
// Function URL sees only its own host. Terraform puts a line in front of this
// file that sets SITE and OLD from the region's stack file (main.tf).
/* global SITE, OLD */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- CloudFront calls it by name.
function handler(event) {
  const req = event.request;
  const host = req.headers.host.value;
  if (OLD.indexOf(host) !== -1) {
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
        location: { value: "https://" + SITE + req.uri + (query.length ? "?" + query.join("&") : "") },
      },
    };
  }
  req.headers["x-forwarded-host"] = { value: host };
  return req;
}
