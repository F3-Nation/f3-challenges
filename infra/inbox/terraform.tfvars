# F3 Challenges remote inbox (Patrick and Conner). No secret values here:
# each party secret is created empty and its value is put out of band.
aws_profile = "f3muletown"
region      = "us-east-1"
prefix      = "f3-challenges-inbox"
parties     = ["patrick", "conner"]

# Open between the two parties.
allow_lists = {
  read      = {}
  doc_write = {}
}

# The account's Lambda concurrency quota is 10, which is also the minimum
# unreserved pool, so nothing can be reserved. -1 leaves the function
# unreserved. Raise the quota and set 5 to restore the cap.
reserved_concurrency = -1
