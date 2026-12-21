# The remote inbox: one DynamoDB table, one arm64 Ruby Lambda behind a function
# URL, and one HMAC signing secret per party. Secret values are never set here,
# so they never enter state.
#
# Vendored from change-fabric inbox_remote/infra. Build first: ./build.sh.
# State is local until a backend.tf is added.
terraform {
  required_version = ">= 1.6"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    # Zips the staged package directory (build.sh) at plan time.
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.4"
    }
  }
}

provider "aws" {
  region  = var.region
  profile = var.aws_profile

  default_tags {
    tags = {
      Project   = "f3-challenges"
      ManagedBy = "terraform"
      Root      = "infra/inbox"
    }
  }
}

locals {
  name = "${var.prefix}-agent-inbox"
}
