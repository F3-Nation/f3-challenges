---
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
