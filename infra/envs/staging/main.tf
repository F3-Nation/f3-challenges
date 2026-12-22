# Staging: the Next standalone server on Lambda (Web Adapter) behind a Function
# URL, fronted by CloudFront at ironclad.staging.f3muletown.com. Static files
# come from a private S3 bucket through OAC.
#
# State is local for this first cut (terraform.tfstate in this directory, git
# ignored). It holds no secrets: the app reads them from SSM at startup.
#
# Deploy: bash infra/envs/staging/deploy.sh

terraform {
  required_version = ">= 1.6"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
}

provider "aws" {
  region  = "us-east-1"
  profile = "f3muletown"
  default_tags {
    tags = { app = "ironclad", env = "staging", managed_by = "terraform" }
  }
}

locals {
  name       = "ironclad-staging"
  domain     = "ironclad.staging.f3muletown.com"
  account_id = "141147250900"
  zip        = "${path.module}/../../../out/lambda.zip"
  # Top-level files in public/ are served from S3; icons/ as a folder.
  public_paths = concat([for f in fileset("${path.module}/../../../public", "*") : "/${f}"], ["/icons/*"])
  lwa_layer    = "arn:aws:lambda:us-east-1:753240598075:layer:LambdaAdapterLayerArm64:27"

  # The published site copy (docs/runbook.md, Site copy). scripts/copy-store.ts
  # writes this key; no CloudFront path serves it and no deploy uploads to it.
  copy_key = "content/site-copy.json"
}

data "aws_route53_zone" "root" {
  name = "f3muletown.com."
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
    # Staging reuses the prod database until a person writes its own DATABASE_URL.
    # By name only, matching SSM_NAMES and SSM_EXTRA below. Takes effect on the
    # next staging apply by whoever holds staging state; until then staging runs
    # the loader's load-everything mode, which still works.
    Statement = [{
      Effect = "Allow"
      Action = ["ssm:GetParameters"]
      Resource = [
        "arn:aws:ssm:us-east-1:${local.account_id}:parameter/ironclad/staging/DATABASE_URL",
        "arn:aws:ssm:us-east-1:${local.account_id}:parameter/ironclad/staging/BETTER_AUTH_SECRET",
        "arn:aws:ssm:us-east-1:${local.account_id}:parameter/ironclad/prod/DATABASE_URL",
      ]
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
  retention_in_days = 14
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
  timeout          = 30
  layers           = [local.lwa_layer]

  environment {
    variables = {
      AWS_LAMBDA_EXEC_WRAPPER      = "/opt/bootstrap"
      AWS_LWA_PORT                 = "8080"
      AWS_LWA_READINESS_CHECK_PATH = "/favicon.ico"
      SSM_PREFIX                   = "/ironclad/staging/"
      SSM_NAMES                    = "DATABASE_URL BETTER_AUTH_SECRET"
      SSM_EXTRA                    = "/ironclad/prod/DATABASE_URL"
      BETTER_AUTH_URL              = "https://${local.domain}"
      PG_POOL_MAX                  = "2"
      NODE_OPTIONS                 = "--enable-source-maps"
      COPY_URL                     = "https://${aws_s3_bucket.assets.bucket_regional_domain_name}/${local.copy_key}"
    }
  }

  depends_on = [aws_cloudwatch_log_group.fn, aws_iam_role_policy.ssm]
}

resource "aws_lambda_function_url" "app" {
  function_name      = aws_lambda_function.app.function_name
  authorization_type = "NONE"
}

# --- Static assets --------------------------------------------------------

resource "aws_s3_bucket" "assets" {
  bucket = "ironclad-assets-staging-${local.account_id}"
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

# --- Certificate and DNS --------------------------------------------------

resource "aws_acm_certificate" "site" {
  domain_name       = local.domain
  validation_method = "DNS"
  lifecycle { create_before_destroy = true }
}

resource "aws_route53_record" "cert" {
  for_each = { for o in aws_acm_certificate.site.domain_validation_options : o.domain_name => o }
  zone_id  = data.aws_route53_zone.root.zone_id
  name     = each.value.resource_record_name
  type     = each.value.resource_record_type
  records  = [each.value.resource_record_value]
  ttl      = 300
}

resource "aws_acm_certificate_validation" "site" {
  certificate_arn         = aws_acm_certificate.site.arn
  validation_record_fqdns = [for r in aws_route53_record.cert : r.fqdn]
}

resource "aws_route53_record" "site" {
  for_each = toset(["A", "AAAA"])
  zone_id  = data.aws_route53_zone.root.zone_id
  name     = local.domain
  type     = each.key
  alias {
    name                   = aws_cloudfront_distribution.site.domain_name
    zone_id                = aws_cloudfront_distribution.site.hosted_zone_id
    evaluate_target_health = false
  }
}

# --- CloudFront -----------------------------------------------------------

# Server actions compare Origin with X-Forwarded-Host; the Function URL sees its
# own host, so pass the viewer's along.
resource "aws_cloudfront_function" "forward_host" {
  name    = "${local.name}-forward-host"
  runtime = "cloudfront-js-2.0"
  publish = true
  code    = <<-JS
    function handler(event) {
      var req = event.request;
      req.headers["x-forwarded-host"] = { value: req.headers.host.value };
      return req;
    }
  JS
}

resource "aws_cloudfront_response_headers_policy" "noindex" {
  name = "${local.name}-noindex"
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
  aliases         = [local.domain]
  comment         = "Iron Clad staging (Next on Lambda)"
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
    response_headers_policy_id = aws_cloudfront_response_headers_policy.noindex.id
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
      response_headers_policy_id = aws_cloudfront_response_headers_policy.noindex.id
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

output "url" { value = "https://${local.domain}" }
output "distribution_id" { value = aws_cloudfront_distribution.site.id }
output "assets_bucket" { value = aws_s3_bucket.assets.bucket }
output "function_url" { value = aws_lambda_function_url.app.function_url }
