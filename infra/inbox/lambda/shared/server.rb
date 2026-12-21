# frozen_string_literal: true

require 'base64'
require 'json'
require 'openssl'
require 'time'
require 'uri'
require_relative 'signer'
require_relative 'dynamo_store'

# The inbox API over a Lambda function URL event (payload 2.0), at parity with
# the frozen protocol (docs: inbox_remote/infra/README.md). Shared by the
# Lambda (build.sh copies this directory) and `remote selftest`. Each request is
# size-checked, authenticated (per-party HMAC), checked against the replay
# cache, then routed. One log line per request: method, route, status and
# party, never content.
class InboxApp
  MAX_BODY_BYTES = 64 * 1024
  MAX_POLL = 100
  DEFAULT_POLL = 50
  MAX_SKEW = 300
  MIN_SECRET_BYTES = 32
  NAME = /\A[A-Za-z0-9][A-Za-z0-9._-]{0,63}\z/
  ROUTES = [
    [ 'POST', %r{\A/messages/([^/]+)\z}, 'POST /messages/{role}', :post_message ],
    [ 'GET', %r{\A/messages/([^/]+)\z}, 'GET /messages/{role}', :get_messages ],
    [ 'PUT', %r{\A/docs/([^/]+)\z}, 'PUT /docs/{name}', :put_doc ],
    [ 'GET', %r{\A/docs/([^/]+)\z}, 'GET /docs/{name}', :get_doc ],
    [ 'GET', %r{\A/whoami\z}, 'GET /whoami', :whoami ]
  ].freeze

  # The optional allow-list from INBOX_POLICY. Open by default: a party with
  # no read entry polls every role, and a doc with no doc_write entry (and no
  # "*" entry) is writable by every party. Sends and doc reads are always open.
  class Policy
    def initialize(json = nil)
      data = json.to_s.strip.empty? ? {} : JSON.parse(json)
      @read = data['read'] || {}
      @doc_write = data['doc_write'] || {}
    end

    def can_read?(party, role)
      return true unless @read.key?(party)

      roles = Array(@read[party])
      roles.include?('*') || roles.include?(role)
    end

    def can_write_doc?(party, name)
      writers = @doc_write.fetch(name) { @doc_write.fetch('*', nil) }
      writers.nil? || Array(writers).include?(party)
    end
  end

  # secrets maps a party to its signing secret; one under 32 bytes is ignored
  # so an unset secret can never authenticate.
  def initialize(store:, secrets:, policy: Policy.new, now: -> { Time.now }, log: ->(line) { puts line })
    @store, @policy, @now, @log = store, policy, now, log
    @secrets = secrets.select { |_party, secret| secret.to_s.bytesize >= MIN_SECRET_BYTES }
  end

  def call(event)
    request = Request.decode(event)
    party, response = serve(request)
    @log.call(JSON.generate(msg: 'request', method: request.method, route: route_of(request) || 'unmatched',
                            status: response[:statusCode], party: party.to_s))
    response
  rescue ArgumentError
    # A path or query that does not percent-decode: refused before auth.
    response = json(400, error: 'bad_request')
    @log.call(JSON.generate(msg: 'request', method: Request.new(event).method, route: 'unmatched',
                            status: 400, party: ''))
    response
  end

  private

  # The path and query are percent-decoded once, here; ArgumentError if
  # either does not decode.
  Request = Struct.new(:event, :path, :query) do
    def self.decode(event)
      new(event, URI.decode_www_form_component(event['rawPath'].to_s.gsub('+', '%2B')),
          URI.decode_www_form(event['rawQueryString'].to_s))
    end

    def method = event.dig('requestContext', 'http', 'method').to_s.upcase
    def headers = (event['headers'] || {}).transform_keys(&:downcase)
    def header(name) = headers[name].to_s

    def body
      raw = event['body'].to_s
      event['isBase64Encoded'] ? Base64.decode64(raw) : raw.b
    end

    def param(name) = query.find { |k, _v| k == name }&.last
  end

  def serve(request)
    declared = request.header('content-length')
    return [ nil, too_large ] if declared.match?(/\A\d+\z/) && declared.to_i > MAX_BODY_BYTES

    body = request.body
    return [ nil, too_large ] if body.bytesize > MAX_BODY_BYTES

    party = authenticate(request, body)
    return [ nil, json(401, error: 'unauthorized') ] unless party

    begin
      # Held until the signature itself can no longer pass the skew check,
      # which for a timestamp ahead of the clock is later than now + skew.
      expires_at = [ @now.call.to_i, request.header('x-inbox-timestamp').to_i ].max + MAX_SKEW
      @store.claim_nonce(OpenSSL::Digest::SHA256.hexdigest(request.header('x-inbox-signature')), expires_at)
    rescue InboxDynamoStore::Replay
      return [ party, json(409, error: 'replay') ]
    end
    [ party, route(request, party, body) ]
  rescue StandardError => e
    @log.call(JSON.generate(msg: 'store', err: e.class.name))
    [ party, json(500, error: 'internal') ]
  end

  def authenticate(request, body)
    party = request.header('x-inbox-party')
    secret = @secrets[party]
    ts = request.header('x-inbox-timestamp')
    return unless secret && ts.match?(/\A[+-]?\d+\z/)
    return if (@now.call.to_i - ts.to_i).abs > MAX_SKEW

    want = InboxRemote::Signer.sign(secret, request.method, request.path, request.query, ts, body)
    party if OpenSSL.secure_compare(want, request.header('x-inbox-signature'))
  end

  def route_of(request)
    ROUTES.find { |m, re, _l, _h| m == request.method && request.path.match?(re) }&.at(2)
  end

  def route(request, party, body)
    ROUTES.each do |m, re, _label, handler|
      match = re.match(request.path)
      return send(handler, match[1], request, party, body) if match && m == request.method
    end
    allowed = ROUTES.select { |_m, re, _l, _h| re.match?(request.path) }.map(&:first)
    return json(404, error: 'not_found') if allowed.empty?

    # Like Go's ServeMux: a known path with the wrong method. HEAD is not
    # served, so it is not listed.
    allow = allowed.uniq.sort.join(', ')
    respond(405, "Method Not Allowed\n", 'content-type' => 'text/plain; charset=utf-8',
                                         'x-content-type-options' => 'nosniff', 'allow' => allow)
  end

  def whoami(_arg, _request, party, _body) = json(200, party: party)

  def post_message(role, _request, party, body)
    return json(400, error: 'bad_role') unless role.match?(NAME)

    input = message_input(body) or return json(400, error: 'bad_message', hint: 'JSON {"subject":"...","body":"..."}')
    json(201, message_json(@store.put_message(role: role, from: party, subject: input['subject'], body: input['body'].to_s)))
  end

  def message_input(body)
    input = JSON.parse(body.dup.force_encoding('UTF-8'))
    return unless input.is_a?(Hash) && input['subject'].is_a?(String) && !input['subject'].empty?
    return unless input['body'].nil? || input['body'].is_a?(String)

    input
  rescue JSON::ParserError
    nil
  end

  def get_messages(role, request, party, _body)
    return json(400, error: 'bad_role') unless role.match?(NAME)
    return json(403, error: 'forbidden') unless @policy.can_read?(party, role)

    limit = DEFAULT_POLL
    if (text = request.param('limit')) && !text.empty?
      return json(400, error: 'bad_limit') unless text.match?(/\A[+-]?\d+\z/) && text.to_i.between?(1, MAX_POLL)

      limit = text.to_i
    end
    since = request.param('since').to_s
    messages = @store.messages(role, since, limit)
    json(200, messages: messages.map { |m| message_json(m) }, cursor: messages.empty? ? since : messages.last[:cursor])
  end

  def put_doc(name, _request, party, body)
    return json(400, error: 'bad_name') unless name.match?(NAME)
    return json(403, error: 'forbidden') unless @policy.can_write_doc?(party, name)

    doc = @store.put_doc(name: name, updated_by: party, body: body.dup.force_encoding('UTF-8'))
    json(200, name: doc[:name], version: doc[:version], updated_by: doc[:updated_by],
              updated: InboxDynamoStore.rfc3339_nano(doc[:updated]))
  end

  def get_doc(name, _request, _party, _body)
    return json(400, error: 'bad_name') unless name.match?(NAME)

    doc = @store.latest_doc(name) or return json(404, error: 'not_found')
    respond(200, doc[:body], 'content-type' => 'text/plain; charset=utf-8', 'x-doc-version' => doc[:version],
                             'x-doc-updated-by' => doc[:updated_by], 'x-doc-updated' => doc[:updated].utc.iso8601)
  end

  def message_json(msg)
    { role: msg[:role], cursor: msg[:cursor], from: msg[:from], subject: msg[:subject], body: msg[:body],
      created: InboxDynamoStore.rfc3339_nano(msg[:created]) }
  end

  def too_large = json(413, error: 'too_large', max_bytes: MAX_BODY_BYTES)

  # Like Go's json.Encoder: one value and a newline.
  def json(status, value) = respond(status, "#{JSON.generate(value)}\n", 'content-type' => 'application/json')

  def respond(status, body, headers)
    text = body.to_s.dup.force_encoding('UTF-8')
    return { statusCode: status, headers: headers, body: text, isBase64Encoded: false } if text.valid_encoding?

    { statusCode: status, headers: headers, body: Base64.strict_encode64(body.to_s.b), isBase64Encoded: true }
  end
end
