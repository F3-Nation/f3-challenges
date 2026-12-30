# One site: the Next standalone server on Lambda (Web Adapter) behind a Function
# URL, fronted by CloudFront. Static files come from a private S3 bucket through
# OAC. The same files make every environment: each value that differs is a
# variable, set by the region's stack.tfvars.json (variables.tf).
#
# State: S3 (backend.tf). It holds no secrets: the app and the cron caller read
# them from SSM at run time, by name.
#
# Deploy: bash scripts/deploy.sh staging|prod (docs/runbook.md, Deploy).

terraform {
  required_version = ">= 1.10"
  required_providers {
    aws     = { source = "hashicorp/aws", version = "~> 6.0" }
    archive = { source = "hashicorp/archive", version = "~> 2.7" }
  }
}

provider "aws" {
  region              = "us-east-1"
  allowed_account_ids = [var.account_id]
  default_tags {
    tags = { app = var.name, env = var.env, managed_by = "terraform" }
  }
}

locals {
  name         = "${var.name}-${var.env}"
  zip          = "${path.module}/../../out/lambda.zip"
  public_paths = ["/region/*"]
  lwa_layer    = "arn:aws:lambda:us-east-1:753240598075:layer:LambdaAdapterLayerArm64:27"

  # The published site copy (docs/runbook.md, Site copy). scripts/copy-store.ts
  # writes this key; no CloudFront path serves it and no deploy uploads to it.
  copy_key = "content/site-copy.json"

  ssm_prefix = "/${var.name}/${var.env}/"
  # The only parameters the web Lambda may read. All but FLAGS are required at a
  # cold start. DATABASE_URL_UNPOOLED never loads here. GOOGLE_SA_JSON reads F3
  # Nation's BigQuery. FLAGS is the feature flags (docs/runbook.md, Feature flags).
  # GOOGLE_SA_JSON also writes the region's Google Sheet.
  # Keep the order: it is part of the Lambda's settings.
  ssm_required = concat(
    ["DATABASE_URL", "BETTER_AUTH_SECRET"],
    var.production ? ["CRON_SECRET", "OPS_SECRET"] : [],
    var.send_email ? ["SENDGRID_API_KEY", "SENDGRID_FROM_EMAIL"] : [],
    var.attendance_source == "bigquery" ? ["GOOGLE_SA_JSON"] : [],
    var.attendance_source == "api" ? ["F3_NATION_API_KEY"] : [],
  )
  sheet     = var.production && var.sheet_id != ""
  ssm_names = concat(local.ssm_required, ["FLAGS"])

  # Every CloudFront distribution has this zone id, in every account.
  cloudfront_zone = "Z2FDTNDATAQYW2"
}

data "aws_route53_zone" "root" {
  name = "${var.zone_name}."
}

# One certificate for every name, because a distribution holds only one.
resource "aws_acm_certificate" "site" {
  domain_name               = var.domain
  subject_alternative_names = length(var.redirect_domains) > 0 ? var.redirect_domains : null
  validation_method         = "DNS"
  lifecycle { create_before_destroy = true }
}

# allow_overwrite: ACM uses the same validation record for every certificate of a
# name, so an earlier certificate may have made it.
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
      Resource = [for n in local.ssm_names : "arn:aws:ssm:us-east-1:${var.account_id}:parameter${local.ssm_prefix}${n}"]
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
    variables = merge({
      AWS_LAMBDA_EXEC_WRAPPER      = "/opt/bootstrap"
      AWS_LWA_PORT                 = "8080"
      AWS_LWA_READINESS_CHECK_PATH = "/favicon.ico"
      SSM_PREFIX                   = local.ssm_prefix
      SSM_NAMES                    = join(" ", local.ssm_names)
      SSM_REQUIRED                 = join(" ", local.ssm_required)
      BETTER_AUTH_URL              = "https://${var.domain}"
      PG_POOL_MAX                  = "2"
      NODE_OPTIONS                 = "--enable-source-maps"
      COPY_URL                     = "https://${aws_s3_bucket.assets.bucket_regional_domain_name}/${local.copy_key}"
      },
      var.send_email ? { SEND_EMAIL = "1" } : {},
      # Where the attendance sync reads from.
      var.attendance_source == "" ? {} : { ATTENDANCE_SOURCE = var.attendance_source },
      # Read on the server only, so the public JavaScript never holds it.
      local.sheet ? { SHEET_ID = var.sheet_id } : {},
    )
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
  bucket        = "${var.name}-assets-${var.env}-${var.account_id}"
  force_destroy = var.disposable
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

# Only the app's own name is managed here. A redirect domain's A and AAAA records
# are pointed at the distribution by hand, because an old site may still use them.

resource "aws_route53_record" "site" {
  for_each = toset(["A", "AAAA"])
  zone_id  = data.aws_route53_zone.root.zone_id
  name     = var.domain
  type     = each.key
  alias {
    name                   = aws_cloudfront_distribution.site.domain_name
    zone_id                = local.cloudfront_zone
    evaluate_target_health = false
  }
}

# --- CloudFront -----------------------------------------------------------

resource "aws_cloudfront_function" "forward_host" {
  name    = "${local.name}-forward-host"
  runtime = "cloudfront-js-2.0"
  publish = true
  # The names go in front, so the file stays plain JavaScript that tests can run.
  code = "var SITE = ${jsonencode(var.domain)}, OLD = ${jsonencode(var.redirect_domains)};\n${file("${path.module}/viewer-request.js")}"
}

# Only a production site belongs in search results.
resource "aws_cloudfront_response_headers_policy" "noindex" {
  count = var.production ? 0 : 1
  name  = "${local.name}-noindex"
  custom_headers_config {
    items {
      header   = "X-Robots-Tag"
      value    = "noindex, nofollow"
      override = true
    }
  }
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
  aliases         = concat([var.domain], var.redirect_domains)
  comment         = "${local.name} (Next on Lambda)"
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
    target_origin_id           = "app"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods             = ["GET", "HEAD"]
    cache_policy_id            = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.all_but_host.id
    response_headers_policy_id = one(aws_cloudfront_response_headers_policy.noindex[*].id)
    compress                   = true
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.forward_host.arn
    }
  }

  dynamic "ordered_cache_behavior" {
    for_each = concat(["/_next/static/*"], local.public_paths)
    content {
      path_pattern               = ordered_cache_behavior.value
      target_origin_id           = "assets"
      viewer_protocol_policy     = "redirect-to-https"
      allowed_methods            = ["GET", "HEAD"]
      cached_methods             = ["GET", "HEAD"]
      cache_policy_id            = data.aws_cloudfront_cache_policy.optimized.id
      response_headers_policy_id = one(aws_cloudfront_response_headers_policy.noindex[*].id)
      compress                   = true
    }
  }

  restrictions {
    geo_restriction { restriction_type = "none" }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.site.certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}

# --- Scheduled calls, on production only -----------------------------

data "archive_file" "cron" {
  type        = "zip"
  source_file = "${path.module}/cron/index.mjs"
  output_path = "${path.module}/.build/cron.zip"
}

resource "aws_iam_role" "cron" {
  count = var.production ? 1 : 0
  name  = "${local.name}-cron"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "lambda.amazonaws.com" } }]
  })
}

resource "aws_iam_role_policy_attachment" "cron_logs" {
  count      = var.production ? 1 : 0
  role       = aws_iam_role.cron[0].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole"
}

resource "aws_iam_role_policy" "cron_ssm" {
  count = var.production ? 1 : 0
  name  = "read-cron-secret"
  role  = aws_iam_role.cron[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["ssm:GetParameter"]
      Resource = ["arn:aws:ssm:us-east-1:${var.account_id}:parameter${local.ssm_prefix}CRON_SECRET"]
    }]
  })
}

resource "aws_cloudwatch_log_group" "cron" {
  count             = var.production ? 1 : 0
  name              = "/aws/lambda/${local.name}-cron"
  retention_in_days = 30
}

resource "aws_lambda_function" "cron" {
  count            = var.production ? 1 : 0
  function_name    = "${local.name}-cron"
  role             = aws_iam_role.cron[0].arn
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

# Scheduler invokes asynchronously, with no retries (design choice 8).
resource "aws_lambda_function_event_invoke_config" "cron" {
  count                  = var.production ? 1 : 0
  function_name          = aws_lambda_function.cron[0].function_name
  maximum_retry_attempts = 0
}

resource "aws_iam_role" "scheduler" {
  count = var.production ? 1 : 0
  name  = "${local.name}-scheduler"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "scheduler.amazonaws.com" }
      Condition = { StringEquals = { "aws:SourceAccount" = var.account_id } }
    }]
  })
}

resource "aws_iam_role_policy" "scheduler" {
  count = var.production ? 1 : 0
  name  = "invoke-cron"
  role  = aws_iam_role.scheduler[0].id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "lambda:InvokeFunction", Resource = aws_lambda_function.cron[0].arn }]
  })
}

# 02:00 UTC, as app/lib/attendance.ts runsAt says.
resource "aws_scheduler_schedule" "attendance" {
  count                        = var.production ? 1 : 0
  name                         = "${local.name}-attendance"
  schedule_expression          = "cron(0 2 * * ? *)"
  schedule_expression_timezone = "UTC"
  flexible_time_window { mode = "OFF" }
  target {
    arn      = aws_lambda_function.cron[0].arn
    role_arn = aws_iam_role.scheduler[0].arn
    retry_policy { maximum_retry_attempts = 0 }
  }
}

# Copies the ledger to the region's Google Sheet and emails new comments. Every 30
# minutes, not more: each run wakes the database, which is billed while awake. Off
# without a Sheet, and never deleted, since a deploy refuses a plan that deletes.
resource "aws_scheduler_schedule" "sheet" {
  count                        = var.production ? 1 : 0
  name                         = "${local.name}-sheet"
  state                        = local.sheet ? "ENABLED" : "DISABLED"
  schedule_expression          = "cron(10,40 * * * ? *)"
  schedule_expression_timezone = "UTC"
  flexible_time_window { mode = "OFF" }
  target {
    arn      = aws_lambda_function.cron[0].arn
    role_arn = aws_iam_role.scheduler[0].arn
    input    = jsonencode({ job = "sheet" })
    retry_policy { maximum_retry_attempts = 0 }
  }
}

resource "aws_cloudwatch_log_metric_filter" "sheet_failed" {
  count          = var.production ? 1 : 0
  name           = "${local.name}-sheet-failed"
  log_group_name = aws_cloudwatch_log_group.cron[0].name
  pattern        = "\"sheet failed\""
  metric_transformation {
    name      = "${local.name}-sheet-failed"
    namespace = var.name
    value     = "1"
  }
}

# Three failed runs out of four, so one bad answer from Google says nothing and a
# lasting failure says it once.
resource "aws_cloudwatch_metric_alarm" "sheet_failed" {
  count               = var.production ? 1 : 0
  alarm_name          = "${local.name}-sheet-failed"
  alarm_description   = "The Google Sheet copy keeps failing. PAX can still log. See The Google Sheet in docs/runbook.md."
  namespace           = var.name
  metric_name         = "${local.name}-sheet-failed"
  statistic           = "Sum"
  period              = 1800
  evaluation_periods  = 4
  datapoints_to_alarm = 3
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts[0].arn]
}

# --- Alerts and budget ----------------------------------------------------

# Each person subscribes their own address by hand (runbook, Alerts),
# so no address is in this public repo or in state.
resource "aws_sns_topic" "alerts" {
  count = var.production ? 1 : 0
  name  = "${local.name}-alerts"
}

resource "aws_sns_topic_policy" "alerts" {
  count = var.production ? 1 : 0
  arn   = aws_sns_topic.alerts[0].arn
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = ["budgets.amazonaws.com", "cloudwatch.amazonaws.com"] }
      Action    = "sns:Publish"
      Resource  = aws_sns_topic.alerts[0].arn
      Condition = { StringEquals = { "aws:SourceAccount" = var.account_id } }
    }]
  })
}

resource "aws_cloudwatch_metric_alarm" "lambda_trouble" {
  count               = var.production ? 1 : 0
  alarm_name          = "${local.name}-lambda-trouble"
  alarm_description   = "Prod Lambda throttled or failed, the daily attendance call failed or was throttled, or Scheduler could not deliver it."
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = 1
  threshold           = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts[0].arn]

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
      dimensions  = { FunctionName = aws_lambda_function.cron[0].function_name }
    }
  }
  metric_query {
    id = "cron_throttles"
    metric {
      namespace   = "AWS/Lambda"
      metric_name = "Throttles"
      period      = 300
      stat        = "Sum"
      dimensions  = { FunctionName = aws_lambda_function.cron[0].function_name }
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

# The whole account, not only this site.
resource "aws_budgets_budget" "monthly" {
  count        = var.budget == null ? 0 : 1
  name         = var.budget.name
  budget_type  = "COST"
  limit_amount = var.budget.limit
  limit_unit   = "USD"
  time_unit    = "MONTHLY"
  notification {
    comparison_operator       = "GREATER_THAN"
    threshold                 = 80
    threshold_type            = "PERCENTAGE"
    notification_type         = "ACTUAL"
    subscriber_sns_topic_arns = [aws_sns_topic.alerts[0].arn]
  }
  notification {
    comparison_operator       = "GREATER_THAN"
    threshold                 = 100
    threshold_type            = "PERCENTAGE"
    notification_type         = "FORECASTED"
    subscriber_sns_topic_arns = [aws_sns_topic.alerts[0].arn]
  }
}

output "url" {
  value = "https://${var.domain}"
}
output "distribution_id" { value = aws_cloudfront_distribution.site.id }
output "distribution_domain" { value = aws_cloudfront_distribution.site.domain_name }
output "assets_bucket" { value = aws_s3_bucket.assets.bucket }
output "function_url" { value = aws_lambda_function_url.app.function_url }
output "alerts_topic_arn" { value = one(aws_sns_topic.alerts[*].arn) }
