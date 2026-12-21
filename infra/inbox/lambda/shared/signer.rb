# frozen_string_literal: true

require 'openssl'

# The frozen request signature, shared by the client (scripts/inbox_remote.rb)
# and the server (inbox_remote/infra/lambda, where build.sh copies this file):
# hex HMAC-SHA256 of METHOD|TARGET|TS|hex(sha256(body)). TARGET is the path,
# plus `?` and the query re-encoded like Go url.Values.Encode: keys sorted
# (values keep their order), QueryEscape, space as +.
module InboxRemote
  module Signer
    module_function

    def escape(text)
      text.to_s.b.gsub(/[^A-Za-z0-9\-_.~ ]/) { |c| format('%%%02X', c.ord) }.tr(' ', '+')
    end

    # Takes a hash or an array of [key, value] pairs.
    def query_string(query)
      pairs = (query || {}).map { |k, v| [ k.to_s, v.to_s ] }
      pairs.each_with_index.sort_by { |(k, _v), i| [ k, i ] }.map { |(k, v), _i| "#{escape(k)}=#{escape(v)}" }.join('&')
    end

    def target(path, query = nil)
      q = query_string(query)
      q.empty? ? path : "#{path}?#{q}"
    end

    def canonical(method, path, query, timestamp, body)
      [ method.to_s.upcase, target(path, query), timestamp.to_s, OpenSSL::Digest::SHA256.hexdigest(body.to_s.b) ].join('|')
    end

    def sign(secret, method, path, query, timestamp, body)
      OpenSSL::HMAC.hexdigest('SHA256', secret.to_s, canonical(method, path, query, timestamp, body))
    end
  end
end
