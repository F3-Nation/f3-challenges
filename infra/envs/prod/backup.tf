# The nightly backup: CodeBuild runs ops/backup/nightly.sh in the stock Postgres
# image, proves the dump restores, and saves it to a private bucket. Restoring is
# in docs/runbook.md, "Recovering the season".

locals {
  backup_name    = "${local.name}-backup"
  backup_scripts = ["nightly.sh", "backup.sh", "check-dump.sh", "totals.sql", "counts.sql"]
}

resource "aws_s3_bucket" "backups" {
  bucket = "ironclad-backups-prod-${local.account_id}"
  lifecycle { prevent_destroy = true }
}

resource "aws_s3_bucket_public_access_block" "backups" {
  bucket                  = aws_s3_bucket.backups.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "backups" {
  bucket = aws_s3_bucket.backups.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_policy" "backups" {
  bucket     = aws_s3_bucket.backups.id
  depends_on = [aws_s3_bucket_public_access_block.backups]
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "HttpsOnly"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [aws_s3_bucket.backups.arn, "${aws_s3_bucket.backups.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
}

# Nightly copies go after 180 days, past the April 30 wind-down. A deleted or
# replaced file stays recoverable for 30 more. Nothing under final/ expires.
resource "aws_s3_bucket_lifecycle_configuration" "backups" {
  bucket     = aws_s3_bucket.backups.id
  depends_on = [aws_s3_bucket_versioning.backups]
  rule {
    id     = "nightly"
    status = "Enabled"
    filter { prefix = "nightly/" }
    expiration { days = 180 }
    noncurrent_version_expiration { noncurrent_days = 30 }
  }
}

resource "aws_s3_object" "backup_scripts" {
  for_each    = toset(local.backup_scripts)
  bucket      = aws_s3_bucket.backups.id
  key         = "scripts/${each.key}"
  source      = "${path.module}/../../../ops/backup/${each.key}"
  source_hash = filemd5("${path.module}/../../../ops/backup/${each.key}")
}

resource "aws_cloudwatch_log_group" "backup" {
  name              = "/aws/codebuild/${local.backup_name}"
  retention_in_days = 30
}

resource "aws_iam_role" "backup" {
  name = local.backup_name
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "codebuild.amazonaws.com" }
      Condition = { StringEquals = { "aws:SourceAccount" = local.account_id } }
    }]
  })
}

# It can add a backup. It cannot read or delete one.
resource "aws_iam_role_policy" "backup" {
  name = "run-backup"
  role = aws_iam_role.backup.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.backup.arn}:*"
      },
      {
        Effect   = "Allow"
        Action   = ["ssm:GetParameter"]
        Resource = [for n in ["BACKUP_DATABASE_URL", "OPS_SECRET"] : "arn:aws:ssm:us-east-1:${local.account_id}:parameter${local.ssm_prefix}${n}"]
      },
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject"]
        Resource = "${aws_s3_bucket.backups.arn}/scripts/*"
      },
      {
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = "${aws_s3_bucket.backups.arn}/nightly/*"
      },
      {
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = aws_s3_bucket.backups.arn
      },
    ]
  })
}

resource "aws_codebuild_project" "backup" {
  name                   = local.backup_name
  description            = "Nightly tested backup of the Iron Clad database"
  service_role           = aws_iam_role.backup.arn
  build_timeout          = 15
  queued_timeout         = 30
  concurrent_build_limit = 1

  # The Postgres image has no CA certificates, so CodeBuild cannot fetch a source
  # or a secret for it. The job installs them first, then fetches both itself.
  source {
    type      = "NO_SOURCE"
    buildspec = <<-YAML
      version: 0.2
      env:
        shell: bash
      phases:
        install:
          commands:
            - apt-get update -qq && apt-get install -yqq --no-install-recommends awscli ca-certificates curl >/dev/null
            - aws s3 cp --only-show-errors --recursive "s3://$BUCKET/scripts/" /tmp/scripts/
            - chmod +x /tmp/scripts/*.sh # S3 does not keep it
        build:
          commands:
            - bash /tmp/scripts/nightly.sh
    YAML
  }

  artifacts { type = "NO_ARTIFACTS" }

  environment {
    type         = "ARM_CONTAINER"
    compute_type = "BUILD_GENERAL1_SMALL"
    # postgres:18, by digest. Its tools must match the live server's version.
    image                       = "public.ecr.aws/docker/library/postgres@sha256:5bf055c7e002b432aea71501b03b09c53097f68e4456a87529efb48637fae579"
    image_pull_credentials_type = "SERVICE_ROLE"
    environment_variable {
      name  = "BUCKET"
      value = aws_s3_bucket.backups.bucket
    }
    environment_variable {
      name  = "SSM_PREFIX"
      value = local.ssm_prefix
    }
    environment_variable {
      name  = "APP_URL"
      value = "https://${local.domain}"
    }
  }

  logs_config {
    cloudwatch_logs { group_name = aws_cloudwatch_log_group.backup.name }
  }

  depends_on = [aws_iam_role_policy.backup, aws_s3_object.backup_scripts]
}

resource "aws_iam_role" "backup_scheduler" {
  name = "${local.backup_name}-scheduler"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "scheduler.amazonaws.com" }
      Condition = { StringEquals = { "aws:SourceAccount" = local.account_id } }
    }]
  })
}

resource "aws_iam_role_policy" "backup_scheduler" {
  name = "start-backup"
  role = aws_iam_role.backup_scheduler.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "codebuild:StartBuild", Resource = aws_codebuild_project.backup.arn }]
  })
}

# 2:30 am Central, 3:30 am from March 14. In UTC, because 2:30 am does not
# exist in Central time on March 14.
resource "aws_scheduler_schedule" "backup" {
  name                         = local.backup_name
  schedule_expression          = "cron(30 8 * * ? *)"
  schedule_expression_timezone = "UTC"
  flexible_time_window { mode = "OFF" }
  target {
    arn      = "arn:aws:scheduler:::aws-sdk:codebuild:startBuild"
    role_arn = aws_iam_role.backup_scheduler.arn
    input    = jsonencode({ ProjectName = aws_codebuild_project.backup.name })
    retry_policy { maximum_retry_attempts = 2 }
  }
}

# A backup that fails sends an email. One that never starts shows as a scheduler
# error in the lambda-trouble alarm, and turns the organizer page red.
resource "aws_cloudwatch_metric_alarm" "backup_failed" {
  alarm_name          = "${local.backup_name}-failed"
  alarm_description   = "The nightly backup failed. Read its log in CodeBuild, ${local.backup_name}."
  namespace           = "AWS/CodeBuild"
  metric_name         = "FailedBuilds"
  dimensions          = { ProjectName = aws_codebuild_project.backup.name }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

output "backups_bucket" { value = aws_s3_bucket.backups.bucket }
