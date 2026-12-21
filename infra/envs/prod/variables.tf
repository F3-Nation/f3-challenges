variable "serve_prod_host" {
  description = "Attach ironclad.f3muletown.com to this distribution and point its DNS here. False until the cutover."
  type        = bool
  default     = false
}
