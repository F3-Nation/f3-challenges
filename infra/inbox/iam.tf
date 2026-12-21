data "aws_iam_policy_document" "assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "inbox" {
  name               = local.name
  assume_role_policy = data.aws_iam_policy_document.assume.json
}

# Only what the handler calls: three table actions, each party secret's value,
# and its own log group.
data "aws_iam_policy_document" "inbox" {
  statement {
    actions   = ["dynamodb:PutItem", "dynamodb:Query", "dynamodb:UpdateItem"]
    resources = [aws_dynamodb_table.inbox.arn]
  }

  dynamic "statement" {
    for_each = length(var.parties) > 0 ? [1] : []
    content {
      actions   = ["secretsmanager:GetSecretValue"]
      resources = [for s in aws_secretsmanager_secret.party : s.arn]
    }
  }

  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.inbox.arn}:*"]
  }
}

resource "aws_iam_role_policy" "inbox" {
  role   = aws_iam_role.inbox.id
  policy = data.aws_iam_policy_document.inbox.json
}
