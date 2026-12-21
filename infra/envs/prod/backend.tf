# Prod state lives in the shared state bucket, with S3-native locking.
terraform {
  backend "s3" {
    bucket       = "f3muletown-tfstate-141147250900"
    key          = "ironclad-prod/terraform.tfstate"
    region       = "us-east-1"
    encrypt      = true
    use_lockfile = true
  }
}
