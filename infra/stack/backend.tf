# State lives in the region's own bucket, with S3-native locking. The bucket,
# the key (<name>-<env>/terraform.tfstate) and the AWS region are passed by
# scripts/deploy.sh, from the region's files.
terraform {
  backend "s3" {
    encrypt      = true
    use_lockfile = true
  }
}
