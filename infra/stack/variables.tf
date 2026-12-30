# Every value a region or an environment sets, in its stack.tfvars.json. There are
# no defaults, so a missing one stops the plan. Only sheet_id may be left out. app/lib/region-schema.ts checks
# the same file before it is uploaded.

variable "name" {
  description = "Short name that starts every AWS name, such as trailhead. Never change it on a live stack."
  type        = string
  nullable    = false
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,18}[a-z0-9]$", var.name))
    error_message = "name must be 3 to 20 lowercase letters, digits and dashes. It starts with a letter and does not end with a dash."
  }
}

variable "env" {
  description = "Which site this is: staging or prod."
  type        = string
  nullable    = false
  validation {
    condition     = contains(["staging", "prod"], var.env)
    error_message = "env must be staging or prod."
  }
}

variable "production" {
  description = "True for the site PAX use. Adds the daily run, the nightly backup and the alarms, and lets search engines in."
  type        = bool
  nullable    = false
}

variable "account_id" {
  description = "The AWS account this stack belongs in. Terraform refuses any other."
  type        = string
  nullable    = false
  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "account_id must be the 12-digit AWS account number, as text."
  }
}

variable "domain" {
  description = "The site's address, such as challenges.example.com."
  type        = string
  nullable    = false
  validation {
    condition     = can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$", var.domain)) && (var.domain == var.zone_name || endswith(var.domain, ".${var.zone_name}"))
    error_message = "domain must be a lowercase host name, equal to zone_name or a name under it."
  }
}

variable "zone_name" {
  description = "The Route 53 zone that holds the domain, in the same account, such as example.com."
  type        = string
  nullable    = false
  validation {
    condition     = can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$", var.zone_name))
    error_message = "zone_name must be a lowercase domain name with no dot at the end."
  }
}

variable "redirect_domains" {
  description = "Old addresses in the same zone that redirect to the domain. Usually empty."
  type        = list(string)
  nullable    = false
  validation {
    condition     = alltrue([for d in var.redirect_domains : d != var.domain && endswith(d, ".${var.zone_name}")])
    error_message = "Each redirect domain must be a name under zone_name, and not the domain itself."
  }
}

variable "attendance_source" {
  description = "Where the attendance sync reads F3 Nation from: bigquery, api, or empty for none."
  type        = string
  nullable    = false
  validation {
    condition     = contains(["", "bigquery", "api"], var.attendance_source)
    error_message = "attendance_source must be bigquery, api, or empty for none."
  }
}

variable "send_email" {
  description = "True to send sign-in codes with SendGrid. Without it they print in the Lambda log."
  type        = bool
  nullable    = false
}

variable "budget" {
  description = "A monthly cost alert for the whole account: its name and its limit in dollars. Null for none. Needs production, which has the alert topic."
  type        = object({ name = string, limit = string })
  nullable    = true
  validation {
    condition     = var.budget == null || (var.production && can(regex("^[0-9]+(\\.[0-9]+)?$", var.budget.limit)))
    error_message = "budget needs production to be true, and a limit in dollars as text, such as 20."
  }
}

variable "disposable" {
  description = "True only for a trial stack that will be deleted: its assets bucket can then be destroyed with files in it."
  type        = bool
  nullable    = false
}

variable "sheet_id" {
  description = "The id of the Google Sheet that shows PAX a copy of the ledger. Empty for none. Needs production."
  type        = string
  nullable    = false
  default     = ""
  validation {
    condition     = var.sheet_id == "" || (var.production && var.send_email && var.attendance_source == "bigquery")
    error_message = "sheet_id needs production and send_email to be true, and attendance_source to be bigquery, which loads the Google key."
  }
}
