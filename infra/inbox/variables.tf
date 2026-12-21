variable "aws_profile" {
  description = "AWS CLI profile used for provisioning, in the deployer's own account. No default."
  type        = string
}

variable "region" {
  description = "Region for every resource in this root."
  type        = string
  default     = "us-east-1"
}

variable "prefix" {
  description = "Names the function, table and log group (<prefix>-agent-inbox) and the secrets (<prefix>/agent-inbox/secret/<party>). No default."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{0,40}$", var.prefix))
    error_message = "prefix must be lower case letters, digits and dashes, at most 41 characters."
  }
}

variable "parties" {
  description = "Parties that may sign requests. Each gets an empty Secrets Manager secret; inbox_remote_onboard.rb fills it. No default: an apply that forgot the list would delete every party's secret."
  type        = list(string)

  validation {
    condition     = alltrue([for p in var.parties : can(regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$", p))])
    error_message = "each party must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$."
  }
}

variable "allow_lists" {
  description = "Optional allow-list. Empty is open among parties: a party with no read entry polls every role; a doc with no doc_write entry (and no \"*\" entry) is writable by every party. Sends and doc reads are always open."
  type = object({
    read      = map(list(string))
    doc_write = map(list(string))
  })
  default = {
    read      = {}
    doc_write = {}
  }
}

variable "package_dir" {
  description = "Directory holding the staged Lambda package. Built by build.sh. Zipped at plan time."
  type        = string
  default     = "build/package"
}

variable "reserved_concurrency" {
  description = "Reserved concurrency. Caps spend and blast radius: a flood queues as 429s instead of scaling. Set 0 to stop the service."
  type        = number
  default     = 5
}

variable "log_retention_days" {
  description = "CloudWatch log retention for the function."
  type        = number
  default     = 14
}
