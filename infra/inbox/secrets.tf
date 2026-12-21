# One signing secret per party, created empty. The value is put by the queued
# script inbox_remote_onboard.rb writes, never here, so it never enters state.
resource "aws_secretsmanager_secret" "party" {
  for_each                = toset(var.parties)
  name                    = "${var.prefix}/agent-inbox/secret/${each.key}"
  description             = "HMAC signing secret for remote inbox party ${each.key}"
  recovery_window_in_days = 7
}
