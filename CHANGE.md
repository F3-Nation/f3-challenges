---
change_config:
  project: f3-challenges
  boot:
    # A production build on its own fake database, in the background. It needs
    # the f3-challenges-db container (npm run db:local:up).
    up: "{ [ node_modules/.package-lock.json -nt package-lock.json ] || npm ci --no-audit --no-fund; } && npx tsx scripts/cf-boot.ts up"
    down: npx tsx scripts/cf-boot.ts down
    target_url: http://host.docker.internal:3231
    health:
      # Not /api/health: that is 503 until a nightly backup reports in.
      url: http://localhost:3231/scorecard
      timeout_seconds: 60
  lanes:
    a11y:
      threshold: serious
      # The check signs in once, before every route, and / sends a signed-in PAX
      # to /log. scripts/cf-boot.ts answers /?signed-out as / without the cookies.
      routes: ["/?signed-out", /scorecard, /install, /connect, /organizer/sign-in, /log, /me, /board, /pax/fake-pax-2, /organizer, /organizer/pax, /organizer/more]
      # Signs in as a fake PAX with a personal link, then as a fake organizer.
      # scripts/cf-boot.ts makes both, and answers /cf-boot/organizer.
      auth:
        steps:
          - url: /p/fake-alpha
            submit_selector: main form button
            wait_for_selector: 'nav a[href="/log"][aria-current="page"]'
          - url: /cf-boot/organizer
            submit_selector: 'a[href="/organizer"]'
            wait_for_selector: 'a[href="/organizer/specials"]'
    browserless:
      # cf:screenshot photographs these same routes and sizes.
      routes:
        - /
        - /scorecard
        - /install
        - /connect
        - /organizer/sign-in
        # wait_for names something only a signed-in person sees there.
        - { path: /log, auth: true, wait_for: 'nav a[href="/log"][aria-current="page"]' }
        - { path: /me, auth: true, wait_for: 'nav a[href="/me"][aria-current="page"]' }
        - { path: /board, auth: true, wait_for: 'nav a[href="/board"][aria-current="page"]' }
        - { path: /pax/fake-pax-2, auth: true, wait_for: 'nav a[href="/me"]' }
        - { path: /organizer, auth: true, wait_for: 'a[href="/organizer/specials"]' }
        - { path: /organizer/pax, auth: true, wait_for: 'a[href="/organizer/pax/new"]' }
        - { path: /organizer/more, auth: true, wait_for: 'a[href="/organizer/attendance"]' }
      viewports:
        - { name: phone, width: 390, height: 844 }
        - { name: desktop, width: 1280, height: 800 }
      # The same sign-in as a11y: the config reader takes no YAML aliases.
      auth:
        steps:
          - url: /p/fake-alpha
            submit_selector: main form button
            wait_for_selector: 'nav a[href="/log"][aria-current="page"]'
          - url: /cf-boot/organizer
            submit_selector: 'a[href="/organizer"]'
            wait_for_selector: 'a[href="/organizer/specials"]'
    k6:
      # Two readers for 15 seconds, on the public page that reads the database.
      env: { HEALTH_PATH: /scorecard, VUS: "2", DURATION: "15s" }
      thresholds:
        http_req_failed: "rate<0.01"
        http_req_duration: "p(95)<500"
    zap:
      # The passive baseline: it sends no attacks. Its spider reaches / from here.
      targets: [/scorecard]
change_policy:
  protected_branches: [main]
  # Phone approvals (cf approval console) are verified against this list. Any
  # one listed approver is enough. Needs cf toolkit 0.72.0 or later.
  require_approval_proof: passkey
  approvers:
    - id: patrick
      receipt_key_fingerprint: "sha256:e212e5d5d9eb44f2aa02f31ca76bfe826589416ed4d099fc4775c869ccb16fae"
      rp_id: xelde5suwml5vje7tgg2ibi5h40msdsn.lambda-url.us-east-1.on.aws
    - id: conner
      receipt_key_fingerprint: "sha256:87bf4abb5e6a8447d0e168a1defae52fd5915aa43039166fe0917a3c40743a6d"
      rp_id: jyb2ba2tniif4p6nvk4qcwrep40wvpzn.lambda-url.us-east-1.on.aws
  admin_bypass:
    allowed: true
  gate:
    require_on: promotion
---

# CHANGE.md

Change policy for cf tooling. A script queued for a run by phone approval
runs only when the passkey receipt verifies against `approvers` above,
on this file as it is on `main`.
