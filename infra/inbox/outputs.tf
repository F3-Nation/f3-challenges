output "url" {
  description = "The inbox endpoint: pass it to inbox_store.rb remote init --endpoint."
  value       = aws_lambda_function_url.inbox.function_url
}

output "function_name" {
  description = "Pass it to inbox_remote_onboard.rb onboard --function."
  value       = aws_lambda_function.inbox.function_name
}

output "secret_names" {
  description = "The Secrets Manager secret per party."
  value       = { for p, s in aws_secretsmanager_secret.party : p => s.name }
}
