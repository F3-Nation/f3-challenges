---
change_policy:
  protected_branches: [main]
  # Phone approvals (cf approval console) are verified against these pins.
  require_approval_proof: passkey
  approval_pins:
    receipt_key_fingerprint: "sha256:bc6e7115befb2d08060c09c3776772dcd5050c2174628eca64dc91ded3f8393d"
    rp_id: vepqvjs2wqfeya7fzcb2jyjn3i0sctcn.lambda-url.us-east-1.on.aws
  admin_bypass:
    allowed: true
  gate:
    require_on: promotion
---

# CHANGE.md

Change policy for cf tooling. A script queued for a run by phone approval
runs only when the passkey receipt verifies against `approval_pins` above,
on this file as it is on `main`.
