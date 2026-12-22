# Prod: the Next standalone server on Lambda (Web Adapter) behind a Function
# URL, fronted by CloudFront at ironclad.f3muletown.com. Static files come
# from a private S3 bucket through OAC. Copied from infra/envs/staging.
#
# State: S3 (backend.tf). It holds no secrets: the app and the cron caller read
# them from SSM at run time, by name.
#
# Deploy: bash infra/envs/prod/deploy.sh (docs/runbook.md, Deploy).

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws     = { source = "hashicorp/aws", version = "~> 6.0" }
    archive = { source = "hashicorp/archive", version = "~> 2.7" }
  }
}

provider "aws" {
  region              = "us-east-1"
  allowed_account_ids = ["141147250900"]
  default_tags {
    tags = { app = "ironclad", env = "prod", managed_by = "terraform" }
  }
}

data "aws_caller_identity" "me" {}

locals {
  name         = "ironclad-prod"
  domain       = "ironclad.f3muletown.com"
  old_domain   = "challenges.f3muletown.com" # the 2026 name; viewer-request.js redirects it
  account_id   = data.aws_caller_identity.me.account_id
  zip          = "${path.module}/../../../out/lambda.zip"
  public_paths = concat([for f in fileset("${path.module}/../../../public", "*") : "/${f}"], ["/icons/*"])
  lwa_layer    = "arn:aws:lambda:us-east-1:753240598075:layer:LambdaAdapterLayerArm64:27"

  # The published site copy (docs/runbook.md, Site copy). scripts/copy-store.ts
  # writes this key; no CloudFront path serves it and no deploy uploads to it.
  copy_key = "content/site-copy.json"

  ssm_prefix = "/ironclad/prod/"
  # The only parameters the web Lambda may read, all required at a cold start.
  # GOOGLE_SA_JSON and DATABASE_URL_UNPOOLED never load here.
  ssm_names = ["DATABASE_URL", "BETTER_AUTH_SECRET", "CRON_SECRET", "OPS_SECRET", "SENDGRID_API_KEY", "SENDGRID_FROM_EMAIL", "F3_NATION_API_KEY"]

  # Before the cutover the host is served by the old opening-page distribution,
  # which is not managed here. It stays the rollback target until 1.15.
  old_distribution = "d1zt1798ki03s.cloudfront.net"
  cloudfront_zone  = "Z2FDTNDATAQYW2"
  zone_id          = "Z07905843TYUWPBDCDR3R"
}

data "aws_route53_zone" "root" {
  name = "f3muletown.com."
}

# One certificate for both names, because a distribution holds only one.
resource "aws_acm_certificate" "site" {
  domain_name               = local.domain
  subject_alternative_names = [local.old_domain]
  validation_method         = "DNS"
  lifecycle { create_before_destroy = true }
}

# allow_overwrite: the validation record for local.domain already exists, made
# for the old distribution's certificate. ACM uses the same one for both.
resource "aws_route53_record" "cert" {
  for_each        = { for o in aws_acm_certificate.site.domain_validation_options : o.domain_name => o }
  zone_id         = data.aws_route53_zone.root.zone_id
  name            = each.value.resource_record_name
  type            = each.value.resource_record_type
  ttl             = 300
  records         = [each.value.resource_record_value]
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "site" {
  certificate_arn         = aws_acm_certificate.site.arn
  validation_record_fqdns = [for r in aws_route53_record.cert : r.fqdn]
}

# --- Lambda ---------------------------------------------------------------

resource "aws_iam_role" "fn" {
  name = "${local.name}-fn"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "lambda.amazonaws.com" } }]
  })
}

resource "aws_iam_role_policy_attachment" "logs" {
  role       = aws_iam_role.fn.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy" "ssm" {
  name = "read-ssm"
  role = aws_iam_role.fn.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["ssm:GetParameters"]
      Resource = [for n in local.ssm_names : "arn:aws:ssm:us-east-1:${local.account_id}:parameter${local.ssm_prefix}${n}"]
    }]
  })
}

resource "aws_iam_role_policy" "copy" {
  name = "read-site-copy"
  role = aws_iam_role.fn.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["s3:GetObject"]
      Resource = ["${aws_s3_bucket.assets.arn}/${local.copy_key}"]
    }]
  })
}

resource "aws_cloudwatch_log_group" "fn" {
  name              = "/aws/lambda/${local.name}"
  retention_in_days = 30
}

resource "aws_lambda_function" "app" {
  function_name    = local.name
  role             = aws_iam_role.fn.arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = "run.sh"
  filename         = local.zip
  source_code_hash = fileexists(local.zip) ? filebase64sha256(local.zip) : null
  memory_size      = 1024
  timeout          = 60
  layers           = [local.lwa_layer]

  environment {
    variables = {
      AWS_LAMBDA_EXEC_WRAPPER      = "/opt/bootstrap"
      AWS_LWA_PORT                 = "8080"
      AWS_LWA_READINESS_CHECK_PATH = "/favicon.ico"
      SSM_PREFIX                   = local.ssm_prefix
      SSM_NAMES                    = join(" ", local.ssm_names)
      SSM_REQUIRED                 = join(" ", local.ssm_names)
      BETTER_AUTH_URL              = "https://${local.domain}"
      SEND_EMAIL                   = "1"
      PG_POOL_MAX                  = "2"
      NODE_OPTIONS                 = "--enable-source-maps"
      COPY_URL                     = "https://${aws_s3_bucket.assets.bucket_regional_domain_name}/${local.copy_key}"
    }
  }

  # Code ships with scripts/lambda/ship.sh (static files first). Terraform
  # creates the function from out/lambda.zip once and then leaves the code alone.
  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }

  depends_on = [aws_cloudwatch_log_group.fn, aws_iam_role_policy.ssm]
}

resource "aws_lambda_function_url" "app" {
  function_name      = aws_lambda_function.app.function_name
  authorization_type = "NONE"
}

# --- Static assets --------------------------------------------------------

resource "aws_s3_bucket" "assets" {
  bucket = "ironclad-assets-prod-${local.account_id}"
}

resource "aws_s3_bucket_public_access_block" "assets" {
  bucket                  = aws_s3_bucket.assets.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# Keeps earlier site copy for rollback, whoever writes it. Deploys rewrite the
# public files too, so old versions expire, except each file's newest ten.
resource "aws_s3_bucket_versioning" "assets" {
  bucket = aws_s3_bucket.assets.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_lifecycle_configuration" "assets" {
  bucket     = aws_s3_bucket.assets.id
  depends_on = [aws_s3_bucket_versioning.assets]
  rule {
    id     = "expire-old-versions"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days           = 30
      newer_noncurrent_versions = 10
    }
  }
}

resource "aws_cloudfront_origin_access_control" "assets" {
  name                              = "${local.name}-assets"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_s3_bucket_policy" "assets" {
  bucket = aws_s3_bucket.assets.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "cloudfront.amazonaws.com" }
      Action    = "s3:GetObject"
      Resource  = "${aws_s3_bucket.assets.arn}/*"
      Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.site.arn } }
    }]
  })
}

# --- DNS ------------------------------------------------------------------

# challenges.f3muletown.com is not managed here. Its A and AAAA records are
# swapped in by hand from the old CNAME, in one change batch (docs/runbook.md).

import {
  for_each = toset(["A", "AAAA"])
  to       = aws_route53_record.site[each.key]
  id       = "${local.zone_id}_ironclad.f3muletown.com_${each.key}"
}

resource "aws_route53_record" "site" {
  for_each = toset(["A", "AAAA"])
  zone_id  = data.aws_route53_zone.root.zone_id
  name     = local.domain
  type     = each.key
  alias {
    name                   = var.serve_prod_host ? aws_cloudfront_distribution.site.domain_name : local.old_distribution
    zone_id                = local.cloudfront_zone
    evaluate_target_health = false
  }
}

# --- CloudFront -----------------------------------------------------------

resource "aws_cloudfront_function" "forward_host" {
  name    = "${local.name}-forward-host"
  runtime = "cloudfront-js-2.0"
  publish = true
  code    = file("${path.module}/viewer-request.js")
}

data "aws_cloudfront_cache_policy" "disabled" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_cache_policy" "optimized" {
  name = "Managed-CachingOptimized"
}

data "aws_cloudfront_origin_request_policy" "all_but_host" {
  name = "Managed-AllViewerExceptHostHeader"
}

resource "aws_cloudfront_distribution" "site" {
  enabled         = true
  is_ipv6_enabled = true
  aliases         = var.serve_prod_host ? [local.domain, local.old_domain] : []
  comment         = "Iron Clad prod (Next on Lambda)"
  price_class     = "PriceClass_100"
  http_version    = "http2and3"

  origin {
    origin_id   = "app"
    domain_name = replace(replace(aws_lambda_function_url.app.function_url, "https://", ""), "/", "")
    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
      origin_read_timeout    = 60
    }
  }

  origin {
    origin_id                = "assets"
    domain_name              = aws_s3_bucket.assets.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.assets.id
  }

  default_cache_behavior {
    target_origin_id         = "app"
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods           = ["GET", "HEAD"]
    cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all_but_host.id
    compress                 = true
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.forward_host.arn
    }
  }

  dynamic "ordered_cache_behavior" {
    for_each = concat(["/_next/static/*"], local.public_paths)
    content {
      path_pattern           = ordered_cache_behavior.value
      target_origin_id       = "assets"
      viewer_protocol_policy = "redirect-to-https"
      allowed_methods        = ["GET", "HEAD"]
      cached_methods         = ["GET", "HEAD"]
      cache_policy_id        = data.aws_cloudfront_cache_policy.optimized.id
      compress               = true
    }
  }

  restrictions {
    geo_restriction { restriction_type = "none" }
  }

  viewer_certificate {
    cloudfront_default_certificate = !var.serve_prod_host
    acm_certificate_arn            = var.serve_prod_host ? aws_acm_certificate_validation.site.certificate_arn : null
    ssl_support_method             = var.serve_prod_host ? "sni-only" : null
    minimum_protocol_version       = var.serve_prod_host ? "TLSv1.2_2021" : "TLSv1"
  }
}

# --- Daily attendance call ------------------------------------------------

data "archive_file" "cron" {
  type        = "zip"
  source_file = "${path.module}/cron/index.mjs"
  output_path = "${path.module}/.build/cron.zip"
}

resource "aws_iam_role" "cron" {
  name = "${local.name}-cron"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "lambda.amazonaws.com" } }]
  })
}

resource "aws_iam_role_policy_attachment" "cron_logs" {
  role       = aws_iam_role.cron.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy" "cron_ssm" {
  name = "read-cron-secret"
  role = aws_iam_role.cron.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["ssm:GetParameter"]
      Resource = ["arn:aws:ssm:us-east-1:${local.account_id}:parameter${local.ssm_prefix}CRON_SECRET"]
    }]
  })
}

resource "aws_cloudwatch_log_group" "cron" {
  name              = "/aws/lambda/${local.name}-cron"
  retention_in_days = 30
}

resource "aws_lambda_function" "cron" {
  function_name    = "${local.name}-cron"
  role             = aws_iam_role.cron.arn
  runtime          = "nodejs22.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.cron.output_path
  source_code_hash = data.archive_file.cron.output_base64sha256
  memory_size      = 256
  timeout          = 90
  environment {
    variables = {
      APP_URL     = trimsuffix(aws_lambda_function_url.app.function_url, "/")
      SECRET_NAME = "${local.ssm_prefix}CRON_SECRET"
    }
  }
  depends_on = [aws_cloudwatch_log_group.cron, aws_iam_role_policy.cron_ssm]
}

# Scheduler invokes asynchronously; one run a day, no retries (design choice 8).
resource "aws_lambda_function_event_invoke_config" "cron" {
  function_name          = aws_lambda_function.cron.function_name
  maximum_retry_attempts = 0
}

resource "aws_iam_role" "scheduler" {
  name = "${local.name}-scheduler"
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

resource "aws_iam_role_policy" "scheduler" {
  name = "invoke-cron"
  role = aws_iam_role.scheduler.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "lambda:InvokeFunction", Resource = aws_lambda_function.cron.arn }]
  })
}

# 02:00 UTC, as app/lib/attendance.ts RUNS_AT says.
resource "aws_scheduler_schedule" "attendance" {
  name                         = "${local.name}-attendance"
  schedule_expression          = "cron(0 2 * * ? *)"
  schedule_expression_timezone = "UTC"
  flexible_time_window { mode = "OFF" }
  target {
    arn      = aws_lambda_function.cron.arn
    role_arn = aws_iam_role.scheduler.arn
    retry_policy { maximum_retry_attempts = 0 }
  }
}

# --- Alerts and budget ----------------------------------------------------

# Conner and Patrick subscribe their own addresses by hand (runbook, Alerts),
# so no address is in this public repo or in state.
resource "aws_sns_topic" "alerts" {
  name = "${local.name}-alerts"
}

resource "aws_sns_topic_policy" "alerts" {
  arn = aws_sns_topic.alerts.arn
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = ["budgets.amazonaws.com", "cloudwatch.amazonaws.com"] }
      Action    = "sns:Publish"
      Resource  = aws_sns_topic.alerts.arn
      Condition = { StringEquals = { "aws:SourceAccount" = local.account_id } }
    }]
  })
}

resource "aws_cloudwatch_metric_alarm" "lambda_trouble" {
  alarm_name          = "${local.name}-lambda-trouble"
  alarm_description   = "Prod Lambda throttled or failed, the daily attendance call failed or was throttled, or Scheduler could not deliver it."
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = 1
  threshold           = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]

  metric_query {
    id          = "trouble"
    expression  = "FILL(app_throttles, 0) + FILL(app_errors, 0) + FILL(cron_errors, 0) + FILL(cron_throttles, 0) + FILL(sched_errors, 0) + FILL(sched_dropped, 0)"
    label       = "throttles and errors"
    return_data = true
  }
  metric_query {
    id = "app_throttles"
    metric {
      namespace   = "AWS/Lambda"
      metric_name = "Throttles"
      period      = 300
      stat        = "Sum"
      dimensions  = { FunctionName = aws_lambda_function.app.function_name }
    }
  }
  metric_query {
    id = "app_errors"
    metric {
      namespace   = "AWS/Lambda"
      metric_name = "Errors"
      period      = 300
      stat        = "Sum"
      dimensions  = { FunctionName = aws_lambda_function.app.function_name }
    }
  }
  metric_query {
    id = "cron_errors"
    metric {
      namespace   = "AWS/Lambda"
      metric_name = "Errors"
      period      = 300
      stat        = "Sum"
      dimensions  = { FunctionName = aws_lambda_function.cron.function_name }
    }
  }
  metric_query {
    id = "cron_throttles"
    metric {
      namespace   = "AWS/Lambda"
      metric_name = "Throttles"
      period      = 300
      stat        = "Sum"
      dimensions  = { FunctionName = aws_lambda_function.cron.function_name }
    }
  }
  # Scheduler could not invoke the caller (role, permission, throttle), or gave up.
  metric_query {
    id = "sched_errors"
    metric {
      namespace   = "AWS/Scheduler"
      metric_name = "TargetErrorCount"
      period      = 300
      stat        = "Sum"
      dimensions  = { ScheduleGroup = "default" }
    }
  }
  metric_query {
    id = "sched_dropped"
    metric {
      namespace   = "AWS/Scheduler"
      metric_name = "InvocationDroppedCount"
      period      = 300
      stat        = "Sum"
      dimensions  = { ScheduleGroup = "default" }
    }
  }
}

# The whole account, not only Iron Clad.
resource "aws_budgets_budget" "monthly" {
  name         = "f3muletown-monthly"
  budget_type  = "COST"
  limit_amount = "20"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"
  notification {
    comparison_operator       = "GREATER_THAN"
    threshold                 = 80
    threshold_type            = "PERCENTAGE"
    notification_type         = "ACTUAL"
    subscriber_sns_topic_arns = [aws_sns_topic.alerts.arn]
  }
  notification {
    comparison_operator       = "GREATER_THAN"
    threshold                 = 100
    threshold_type            = "PERCENTAGE"
    notification_type         = "FORECASTED"
    subscriber_sns_topic_arns = [aws_sns_topic.alerts.arn]
  }
}

output "url" {
  value = var.serve_prod_host ? "https://${local.domain}" : "https://${aws_cloudfront_distribution.site.domain_name}"
}
output "distribution_id" { value = aws_cloudfront_distribution.site.id }
output "distribution_domain" { value = aws_cloudfront_distribution.site.domain_name }
output "assets_bucket" { value = aws_s3_bucket.assets.bucket }
output "function_url" { value = aws_lambda_function_url.app.function_url }
output "alerts_topic_arn" { value = aws_sns_topic.alerts.arn }
