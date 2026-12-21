# F3 Challenges remote inbox

A cf:inbox remote inbox for Patrick and Conner: a Ruby Lambda behind a
function URL, one DynamoDB table, and one HMAC secret per party in Secrets
Manager. Account 141147250900 (profile `f3muletown`), us-east-1. Vendored
from change-fabric `inbox_remote/infra` (Terraform, `build.sh`, and the
handler, signer, server and store under `lambda/`). The protocol and the
client verbs are documented in the cf:inbox skill.

- Function and table: `f3-challenges-inbox-agent-inbox`
- Secrets: `f3-challenges-inbox/agent-inbox/secret/patrick` and `.../conner`
- Remote project name: `f3-challenges`
- Allow-lists: open between the two parties

## Deploy

```
./build.sh
AWS_PROFILE=f3muletown terraform init
AWS_PROFILE=f3muletown terraform apply
```

`build.sh` needs Docker. State is a local file, ignored by the repo, until a
`backend.tf` is added (see `backend.tf.example`).

## Secrets

Terraform creates each party secret empty, so secret values never enter
Terraform or its state. To set or rotate one, put a value of at least 32
bytes with `aws secretsmanager put-secret-value --secret-string file://<path>`,
then touch the function (`aws lambda update-function-configuration
--description ...`) so warm instances reload. Each party stages its own
secret locally with `secret_intake.rb push CF_INBOX_SECRET --to
inbox-remote:<party>`. Never paste a secret into chat.

To stop the service, set `reserved_concurrency = 0` and apply.
