variable "serve_prod_host" {
  description = "Attach ironclad.f3muletown.com to this distribution and point its DNS here. Set false only for a host rollback after a failed first cutover (docs/runbook.md)."
  type        = bool
  default     = true
}
